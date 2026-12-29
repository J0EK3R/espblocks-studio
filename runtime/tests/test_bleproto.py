# test_bleproto.py - the Bluetooth upload protocol session (runtime/espbits/_bleproto.py) against an
# in-memory file system. Plain functions and asserts: runs under pytest and the MicroPython unix port.
import hashlib
import struct
from espbits import _bleproto as bp

PIN_KEY = hashlib.sha256(b"salt123456").digest()


class MemFile:
    """File object writing into a MemFs dict."""

    def __init__(self, fs, path, mode):
        self.fs, self.path, self.mode = fs, path, mode
        self.pos = 0
        if "w" in mode:
            fs.files[path] = b""
        self.closed = False

    def write(self, b):
        self.fs.files[self.path] += bytes(b)

    def read(self, n=-1):
        data = self.fs.files[self.path]
        out = data[self.pos:] if n < 0 else data[self.pos:self.pos + n]
        self.pos += len(out)
        return out

    def close(self):
        self.closed = True

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


class MemFs:
    """Minimal file system with the OsFs interface."""

    def __init__(self):
        self.files = {}
        self.dirs = set()

    def exists(self, path):
        return path in self.files or path in self.dirs

    def makedirs(self, path):
        cur = ""
        for part in path.split("/")[1:]:
            cur += "/" + part
            self.dirs.add(cur)

    def open(self, path, mode):
        if "w" not in mode and path not in self.files:
            raise OSError(2)
        return MemFile(self, path, mode)

    def remove(self, path):
        self.files.pop(path, None)

    def replace(self, src, dst):
        self.files[dst] = self.files.pop(src)

    def stat(self, path):
        data = self.files[path]
        return len(data), hashlib.sha256(data).digest()


class Hooks:
    """Records what the session asked the board to do."""

    def __init__(self):
        self.calls = []

    def stop_program(self):
        self.calls.append("stop_program")

    def request_stop(self):
        self.calls.append("request_stop")

    def reset(self):
        self.calls.append("reset")

    def free_mem(self):
        return 123456

    def runtime_version(self):
        return "v1"

    def board_id(self):
        return "iotbit"

    def unique_id(self):
        return "a1b2c3d4e5f6"


class Rig:
    """A session plus a host that sends frames and parses the replies."""

    def __init__(self, **kw):
        self.out = bytearray()
        self.fs = MemFs()
        self.hooks = Hooks()
        self.now = [0]
        self.s = bp.Session(lambda b: self.out.extend(b), self.fs, self.hooks, PIN_KEY, "salt", lambda: self.now[0], **kw)

    def send(self, ftype, payload=b""):
        """Sends one frame and returns all replies as [(type, payload)]."""
        self.s.feed(bp.frame(ftype, payload))
        return self.replies()

    def replies(self):
        out = []
        buf = bytes(self.out)
        self.out[:] = b""
        while buf:
            n = buf[0] | (buf[1] << 8)
            out.append((buf[2], buf[3:2 + n]))
            buf = buf[2 + n:]
        return out

    def login(self):
        r = self.send(bp.HELLO)
        nonce = r[0][1][3:19]
        r = self.send(bp.AUTH, bp.hmac_sha256(PIN_KEY, nonce))
        assert r == [(0x82, bytes([1, 5]))]

    def put(self, path, data, chunk=40):
        """Uploads a file the way the editor does; returns the final reply."""
        sha = hashlib.sha256(data).digest()
        assert self.send(bp.FILE_BEGIN, struct.pack("<I", len(data)) + sha + path.encode())[0][0] == 0x92
        off = 0
        while off < len(data):
            part = data[off:off + chunk]
            self.send(bp.DATA, struct.pack("<II", off, bp.crc32(part)) + part)
            off += len(part)
        self.send(bp.DATA, struct.pack("<II", off, bp.crc32(b"")))
        return self.send(bp.FILE_END)[0]


def _data(off, part):
    return struct.pack("<II", off, bp.crc32(part)) + part


def test_crc32_matches_the_standard_check_value():
    assert bp.crc32(b"123456789") == 0xCBF43926
    assert bp.crc32(b"6789", bp.crc32(b"12345")) == 0xCBF43926


def test_crc32_fallback_without_native_function():
    saved = bp._crc32_native
    bp._crc32_native = None
    try:
        assert bp.crc32(b"123456789") == 0xCBF43926
    finally:
        bp._crc32_native = saved


def test_hmac_sha256_known_vector():
    # RFC 4231 test case 2
    mac = bp.hmac_sha256(b"Jefe", b"what do ya want for nothing?")
    expect = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    got = "".join("%02x" % b for b in mac)
    assert got == expect


def test_hello_reports_mtu_nonce_and_salt():
    r = Rig()
    r.s.set_mtu(185)
    t, p = r.send(bp.HELLO)[0]
    assert t == 0x81 and p[0] == 1 and struct.unpack("<H", p[1:3])[0] == 182
    assert len(p[3:19]) == 16 and p[19] == 1
    assert struct.unpack("<I", p[20:24])[0] == 123456
    assert p[24:] == b"\x02v1\x06iotbit\x04salt\x0ca1b2c3d4e5f6"   # the factory id is the 4th string


def test_commands_need_authentication():
    r = Rig()
    for t in (bp.BEGIN, bp.MKDIR, bp.FILE_BEGIN, bp.DATA, bp.FILE_END, bp.READ, bp.STAT, bp.FINISH, bp.STOP):
        assert r.send(t, b"/lib/espbits")[0] == (0xFF, bytes([bp.E_AUTH])), t
    assert r.hooks.calls == []
    assert r.send(bp.PING)[0][0] == 0xB0        # ping needs no login


def test_wrong_pin_five_times_locks_then_unlocks():
    r = Rig()
    r.send(bp.HELLO)
    for i in range(5):
        assert r.send(bp.AUTH, b"\x00" * 32) == [(0x82, bytes([0, 4 - i]))]
    t, p = r.send(bp.AUTH, b"\x00" * 32)[0]
    assert t == 0xFF and p[0] == bp.E_LOCKED and struct.unpack("<H", p[1:3])[0] == 60
    # even the right answer is refused while locked, also on a new connection
    r.s.connect()
    nonce = r.send(bp.HELLO)[0][1][3:19]
    assert r.send(bp.AUTH, bp.hmac_sha256(PIN_KEY, nonce))[0][1][0] == bp.E_LOCKED
    r.now[0] = 61000
    assert r.send(bp.AUTH, bp.hmac_sha256(PIN_KEY, nonce)) == [(0x82, bytes([1, 5]))]


def test_nonce_is_fresh_per_connection_so_old_answers_fail():
    r = Rig()
    nonce1 = r.send(bp.HELLO)[0][1][3:19]
    answer = bp.hmac_sha256(PIN_KEY, nonce1)
    r.s.connect()
    r.send(bp.HELLO)
    assert r.send(bp.AUTH, answer)[0][1][0] == 0


def test_upload_happy_path_renames_part_file():
    r = Rig()
    r.login()
    assert r.send(bp.BEGIN) == [(0x90, b"")]
    assert r.hooks.calls == ["stop_program"]
    assert r.send(bp.MKDIR, b"/lib/espbits/boards") == [(0x91, b"")]
    assert "/lib/espbits/boards" in r.fs.dirs and "/lib" in r.fs.dirs
    data = bytes(range(256)) * 3
    assert r.put("/lib/espbits/boot.py", data) == (0x94, b"")
    assert r.fs.files == {"/lib/espbits/boot.py": data}          # no .part left behind
    assert r.send(bp.FINISH) == [(0xA0, b"")]
    assert r.hooks.calls[-1] == "reset"


def test_ack_every_eighth_frame_and_on_the_empty_sync_frame():
    r = Rig()
    r.login()
    data = b"x" * 100
    r.send(bp.FILE_BEGIN, struct.pack("<I", 100) + hashlib.sha256(data).digest() + b"/program.py")
    acks = []
    for i in range(10):
        acks += r.send(bp.DATA, _data(i * 10, data[i * 10:i * 10 + 10]))
    assert acks == [(0x93, struct.pack("<I", 80))]
    assert r.send(bp.DATA, _data(100, b"")) == [(0x93, struct.pack("<I", 100))]


def test_bad_crc_is_reported_once_and_the_sender_can_resume():
    r = Rig()
    r.login()
    data = b"abcdefghij" * 5
    r.send(bp.FILE_BEGIN, struct.pack("<I", 50) + hashlib.sha256(data).digest() + b"/program.py")
    assert r.send(bp.DATA, _data(0, data[:10])) == []
    bad = bytearray(_data(10, data[10:20]))
    bad[-1] ^= 0xFF
    assert r.send(bp.DATA, bytes(bad)) == [(0xFF, bytes([bp.E_CRC]) + struct.pack("<I", 10))]
    assert r.send(bp.DATA, _data(20, data[20:30])) == []          # dropped silently while out of line
    assert r.send(bp.DATA, _data(10, data[10:20])) == []          # back in line
    for off in (20, 30, 40):
        r.send(bp.DATA, _data(off, data[off:off + 10]))
    assert r.send(bp.FILE_END) == [(0x94, b"")]
    assert r.fs.files["/program.py"] == data


def test_wrong_offset_reports_the_expected_one():
    r = Rig()
    r.login()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 20) + b"\x00" * 32 + b"/program.py")
    assert r.send(bp.DATA, _data(5, b"abc")) == [(0xFF, bytes([bp.E_OFFSET]) + struct.pack("<I", 0))]


def test_wrong_sha_deletes_the_part_file():
    r = Rig()
    r.login()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 3) + b"\x00" * 32 + b"/program.py")
    r.send(bp.DATA, _data(0, b"abc"))
    assert r.send(bp.FILE_END) == [(0xFF, bytes([bp.E_SHA]))]
    assert r.fs.files == {}


def test_short_file_fails_the_size_check():
    r = Rig()
    r.login()
    sha = hashlib.sha256(b"abcdef").digest()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 6) + sha + b"/program.py")
    r.send(bp.DATA, _data(0, b"abc"))
    assert r.send(bp.FILE_END)[0][1][0] == bp.E_SHA
    assert "/program.py" not in r.fs.files


def test_existing_file_stays_intact_until_the_new_one_is_complete():
    r = Rig()
    r.login()
    r.fs.files["/program.py"] = b"old"
    sha = hashlib.sha256(b"new content").digest()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 11) + sha + b"/program.py")
    r.send(bp.DATA, _data(0, b"new c"))
    assert r.fs.files["/program.py"] == b"old"
    assert r.fs.files["/program.py.part"] == b"new c"
    r.send(bp.DATA, _data(5, b"ontent"))
    assert r.send(bp.FILE_END) == [(0x94, b"")]
    assert r.fs.files == {"/program.py": b"new content"}


def test_disconnect_removes_the_part_file():
    r = Rig()
    r.login()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 10) + b"\x00" * 32 + b"/lib/espbits/VERSION")
    r.send(bp.DATA, _data(0, b"abc"))
    assert "/lib/espbits/VERSION.part" in r.fs.files
    r.s.disconnect()
    assert r.fs.files == {}


def test_a_silent_transfer_is_aborted_on_the_next_frame():
    r = Rig()
    r.login()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 10) + b"\x00" * 32 + b"/program.py")
    r.send(bp.DATA, _data(0, b"abc"))
    r.now[0] = 31000
    assert r.send(bp.DATA, _data(3, b"def")) == [(0xFF, bytes([bp.E_STATE]))]
    assert r.fs.files == {}


def test_path_validation():
    for ok in ("/main.py", "/program.py", "/lib/espbits/VERSION", "/lib/espbits/boards/iotbit.py"):
        assert bp.path_allowed(ok), ok
    for bad in ("", "main.py", "/ble.json", "/boot.py", "/lib/espbits/../../ble.json", "/lib/espbits//x", "/lib/espbits/",
                "/lib/other/x.py", "/program.py.part", "/lib/espbits/./x", "/" + "a" * 130):
        assert not bp.path_allowed(bad), bad
    r = Rig()
    r.login()
    for t in (bp.READ, bp.STAT, bp.MKDIR):
        assert r.send(t, b"/ble.json")[0] == (0xFF, bytes([bp.E_PATH]))
    assert r.send(bp.FILE_BEGIN, struct.pack("<I", 1) + b"\x00" * 32 + b"/ble.json")[0] == (0xFF, bytes([bp.E_PATH]))
    assert r.send(bp.MKDIR, b"/etc")[0] == (0xFF, bytes([bp.E_PATH]))
    assert r.fs.files == {} and r.fs.dirs == set()


def test_read_and_stat():
    r = Rig()
    r.login()
    r.fs.files["/lib/espbits/VERSION"] = b"abc123"
    assert r.send(bp.READ, b"/lib/espbits/VERSION") == [(0x95, b"abc123")]
    assert r.send(bp.READ, b"/lib/espbits/nope")[0] == (0xFF, bytes([bp.E_NOENT]))
    t, p = r.send(bp.STAT, b"/lib/espbits/VERSION")[0]
    assert t == 0x96 and p[0] == 1 and struct.unpack("<I", p[1:5])[0] == 6 and p[5:] == hashlib.sha256(b"abc123").digest()
    t, p = r.send(bp.STAT, b"/lib/espbits/other")[0]
    assert p == b"\x00" * 37
    r.fs.files["/program.py"] = b"x" * 1000
    assert len(r.send(bp.READ, b"/program.py")[0][1]) == 256


def test_frames_split_across_writes_and_merged_in_one_write():
    r = Rig()
    f = bp.frame(bp.PING) + bp.frame(bp.PING)
    for i in range(len(f)):
        r.s.feed(f[i:i + 1])
    assert r.replies() == [(0xB0, b""), (0xB0, b"")]
    r.s.feed(f)
    assert r.replies() == [(0xB0, b""), (0xB0, b"")]


def test_garbage_length_resets_the_parser():
    r = Rig()
    r.s.feed(b"\xff\xff\x01")
    assert r.replies() == [(0xFF, bytes([bp.E_BAD]))]
    assert r.send(bp.PING) == [(0xB0, b"")]


def test_unknown_command_and_state_errors():
    r = Rig()
    r.login()
    assert r.send(0x77)[0] == (0xFF, bytes([bp.E_BAD]))
    assert r.send(bp.DATA, _data(0, b"a"))[0] == (0xFF, bytes([bp.E_STATE]))
    assert r.send(bp.FILE_END)[0] == (0xFF, bytes([bp.E_STATE]))
    assert r.send(bp.FILE_BEGIN, b"short")[0] == (0xFF, bytes([bp.E_BAD]))


def test_stop_and_console():
    r = Rig()
    assert r.s.console(b"hi") is False             # not logged in: nothing leaks
    assert r.replies() == []
    r.login()
    assert r.send(bp.STOP) == [(0xA1, b"")]
    assert r.hooks.calls == ["request_stop"]
    assert r.s.console(b"hi") is True
    assert r.replies() == [(0xC0, b"hi")]


def test_acknowledge_window_restarts_after_a_resync():
    r = Rig()
    r.login()
    data = b"0123456789" * 30
    r.send(bp.FILE_BEGIN, struct.pack("<I", 300) + hashlib.sha256(data).digest() + b"/program.py")
    for i in range(3):
        r.send(bp.DATA, _data(i * 10, data[i * 10:i * 10 + 10]))
    r.send(bp.DATA, _data(50, data[50:60]))                        # frame lost: expect 30
    acks = []
    for i in range(3, 3 + 8):                                       # the sender resumes at 30, counts 8 frames from there
        acks += r.send(bp.DATA, _data(i * 10, data[i * 10:i * 10 + 10]))
    assert acks == [(0x93, struct.pack("<I", 110))]


def test_a_damaged_retry_is_reported_again():
    r = Rig()
    r.login()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 20) + b"\x00" * 32 + b"/program.py")
    bad = bytearray(_data(0, b"abcde"))
    bad[-1] ^= 1
    for _ in range(2):
        assert r.send(bp.DATA, bytes(bad)) == [(0xFF, bytes([bp.E_CRC]) + struct.pack("<I", 0))]


# ---- trusted transports (secure channel): no PIN, message oriented, parameterised sizes ----
def test_trusted_session_needs_no_auth_and_says_so_in_hello():
    r = Rig(trusted=True, max_frame=200)
    hello = r.send(bp.HELLO)[0][1]
    assert struct.unpack("<BH", hello[:3]) == (1, 200) and hello[19] == 0       # authRequired = 0
    assert r.s.authed
    assert r.send(bp.BEGIN) == [(0x90, b"")]                                   # no AUTH needed
    assert r.send(bp.AUTH, b"anything") == [(0x82, bytes([1, 5]))]
    assert r.hooks.calls == ["stop_program"]


def test_trusted_session_keeps_the_pin_path_closed_for_non_trusted():
    r = Rig()
    assert r.send(bp.BEGIN)[0][0] == bp.ERROR and r.send(bp.HELLO)[0][1][19] == 1


def test_trusted_messages_are_frame_aligned_a_lost_half_frame_cannot_shift_later_ones():
    r = Rig(trusted=True, max_frame=200)
    r.s.feed(bp.frame(bp.PING)[:2])                    # a truncated message (the rest never arrives)
    assert r.replies() == []
    assert r.send(bp.PING) == [(0xB0, b"")]            # the next message is parsed from scratch


def test_trusted_read_reply_fits_one_message_and_window_is_configurable():
    r = Rig(trusted=True, max_frame=100, window=2)
    r.fs.files["/program.py"] = b"x" * 400
    assert len(r.send(bp.READ, b"/program.py")[0][1]) == 97
    sha = hashlib.sha256(b"abcd").digest()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 4) + sha + b"/program.py")
    assert r.send(bp.DATA, struct.pack("<II", 0, bp.crc32(b"ab")) + b"ab") == []
    assert r.send(bp.DATA, struct.pack("<II", 2, bp.crc32(b"cd")) + b"cd") == [(0x93, struct.pack("<I", 4))]   # ack after 2 frames


def test_poll_aborts_a_silent_transfer_without_a_next_frame():
    r = Rig(trusted=True)
    sha = hashlib.sha256(b"abcd").digest()
    r.send(bp.FILE_BEGIN, struct.pack("<I", 4) + sha + b"/program.py")
    assert "/program.py.part" in r.fs.files
    r.now[0] += bp.TIMEOUT_MS + 1
    r.s.poll()
    assert "/program.py.part" not in r.fs.files


def test_after_finish_no_further_writes_are_accepted_and_a_second_finish_gets_the_same_reply():
    r = Rig()
    r.login()
    r.send(bp.BEGIN)
    assert r.send(bp.FINISH) == [(0xA0, b"")]
    for ftype, payload in ((bp.BEGIN, b""), (bp.MKDIR, b"/lib/espbits/x"), (bp.FILE_BEGIN, struct.pack("<I", 1) + b"\x00" * 32 + b"/program.py"),
                           (bp.DATA, _data(0, b"x")), (bp.FILE_END, b"")):
        assert r.send(ftype, payload) == [(0xFF, bytes([bp.E_STATE]))]
    assert r.fs.files == {} and not any(p.endswith(".part") for p in r.fs.files)
    assert r.send(bp.FINISH) == [(0xA0, b"")]                       # the repeat of a lossy link
    assert r.hooks.calls.count("reset") == 1                        # the reset was asked for once
    assert r.send(bp.PING) == [(0xB0, b"")]                         # harmless commands still work


def test_a_new_connection_accepts_writes_again():
    r = Rig()
    r.login()
    r.send(bp.FINISH)
    r.s.connect()
    r.login()
    assert r.send(bp.BEGIN) == [(0x90, b"")]
