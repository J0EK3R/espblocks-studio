# _bleproto.py - pure logic of the Bluetooth upload protocol (docs/ble-protocol.md).
#
# No `bluetooth` import here: the session only sees bytes coming in (feed) and a `send(bytes)`
# callable going out, plus a small file system object and a hooks object. That keeps the whole
# protocol testable under CPython, under the MicroPython unix port and against the editor's
# TypeScript implementation. _ble.py connects it to the real radio.

import hashlib
import os
import struct
import time

try:
    import binascii
    _crc32_native = binascii.crc32
except (ImportError, AttributeError):  # a firmware build without binascii.crc32
    _crc32_native = None

try:
    ticks_ms = time.ticks_ms
    ticks_diff = time.ticks_diff
except AttributeError:  # CPython
    def ticks_ms():
        """Milliseconds from a monotonic clock."""
        return int(time.monotonic() * 1000)

    def ticks_diff(a, b):
        """a - b without wrap handling (CPython clocks do not wrap)."""
        return a - b

# ---- constants (keep in sync with editor/ble/protocol.ts) ----
PROTO = 1
MAX_FRAME_LEN = 600          # larger declared frame length = framing error
WINDOW = 8                   # DATA frames per acknowledge
MAX_FAILS = 5                # wrong PINs before the lockout
LOCK_MS = 60000
TIMEOUT_MS = 30000           # no frame during a transfer: abort it
MAX_PATH = 120
READ_MAX = 256

HELLO, AUTH, BEGIN, MKDIR, FILE_BEGIN, DATA, FILE_END, READ, STAT = 0x01, 0x02, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16
FINISH, STOP, PING = 0x20, 0x21, 0x30
OK = 0x80                    # reply type = command type + 0x80 (0x90 for BEGIN, ...)
CONSOLE, ERROR = 0xC0, 0xFF

E_AUTH, E_LOCKED, E_BAD, E_PATH, E_OFFSET, E_CRC, E_SHA, E_NOENT, E_IO, E_STATE = 1, 2, 3, 4, 5, 6, 7, 8, 9, 10


def crc32(data, value=0):
    """CRC-32 (IEEE, same as zlib.crc32) of data, optionally continuing a previous value."""
    if _crc32_native is not None:
        return _crc32_native(data, value) & 0xFFFFFFFF
    crc = value ^ 0xFFFFFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ (0xEDB88320 if crc & 1 else 0)
    return crc ^ 0xFFFFFFFF


def hmac_sha256(key, msg):
    """HMAC-SHA256 by hand (MicroPython has no hmac module)."""
    if len(key) > 64:
        key = hashlib.sha256(key).digest()
    key = key + b"\x00" * (64 - len(key))
    inner = hashlib.sha256(bytes(b ^ 0x36 for b in key) + msg).digest()
    return hashlib.sha256(bytes(b ^ 0x5C for b in key) + inner).digest()


def same_bytes(a, b):
    """Comparison whose run time does not depend on where the first difference is."""
    if len(a) != len(b):
        return False
    diff = 0
    for x, y in zip(a, b):
        diff |= x ^ y
    return diff == 0


def frame(ftype, payload=b""):
    """Wire frame: u16 length, type, payload."""
    return struct.pack("<HB", len(payload) + 1, ftype) + payload


def path_allowed(path):
    """True when a file path may be written / read over BLE (see docs/ble-protocol.md)."""
    if not path or len(path) > MAX_PATH or path[0] != "/" or path.endswith(".part") or path.endswith("/"):
        return False
    parts = path.split("/")[1:]
    for p in parts:
        if p == "" or p == "." or p == "..":
            return False
    return path in ("/main.py", "/program.py") or path.startswith("/lib/espbits/")


def dir_allowed(path):
    """True when a directory may be created (the runtime tree only)."""
    if not path or len(path) > MAX_PATH or path[0] != "/" or path.endswith("/"):
        return False
    for p in path.split("/")[1:]:
        if p == "" or p == "." or p == "..":
            return False
    return path == "/lib" or path == "/lib/espbits" or path.startswith("/lib/espbits/")


class OsFs:
    """File system access through `os` and `open`; `root` is a prefix used by tests ("" on a board)."""

    def __init__(self, root=""):
        self.root = root

    def _p(self, path):
        return self.root + path

    def exists(self, path):
        """True when the path exists."""
        try:
            os.stat(self._p(path))
            return True
        except OSError:
            return False

    def makedirs(self, path):
        """Creates the directory and its parents (existing ones are fine)."""
        cur = ""
        for part in path.split("/")[1:]:
            cur += "/" + part
            try:
                os.mkdir(self._p(cur))
            except OSError:
                pass

    def open(self, path, mode):
        """Opens a file."""
        return open(self._p(path), mode)

    def remove(self, path):
        """Deletes a file, ignoring a missing one."""
        try:
            os.remove(self._p(path))
        except OSError:
            pass

    def replace(self, src, dst):
        """Renames src to dst; an existing dst is removed first (FAT refuses to overwrite)."""
        self.remove(dst)
        os.rename(self._p(src), self._p(dst))

    def stat(self, path):
        """Returns (size, sha256 digest) of a file; raises OSError when missing."""
        size = os.stat(self._p(path))[6]
        h = hashlib.sha256()
        with open(self._p(path), "rb") as f:
            while True:
                b = f.read(512)
                if not b:
                    break
                h.update(b)
        return size, h.digest()


class Session:
    """One protocol endpoint. Lives as long as the radio; per-connection state is reset by connect()."""

    def __init__(self, send, fs, hooks, pin_key=b"", salt="", clock=ticks_ms, trusted=False, max_frame=20, window=WINDOW):
        self._send = send            # send(bytes): complete wire frames for the host
        self.fs = fs
        self.hooks = hooks           # stop_program(), request_stop(), reset(), free_mem(), runtime_version(), board_id(), unique_id()
        self.pin_key = pin_key       # bytes (SHA-256 of salt + pin)
        self.salt = salt
        self._clock = clock
        self.fails = 0               # wrong PINs in a row (survives disconnects)
        self.locked_at = None
        # `trusted` = the transport authenticates the peer itself (secure channel): no PIN, HELLO says authRequired=0.
        # Such transports are message oriented: every message holds exactly one whole frame, so a lost message can never
        # shift the frame boundaries of later ones, and replies are limited to `max_frame` bytes.
        self.trusted = trusted
        self.max_frame = max_frame   # BLE: ATT MTU - 3 of the current link; trusted transports: largest whole frame
        self.window = window         # DATA frames per acknowledge (the editor assumes WINDOW)
        self.connect()

    # ---- connection life cycle ----
    def connect(self):
        """Starts a new connection: fresh nonce, not authenticated, nothing open."""
        self._abort_file()
        self._buf = bytearray()
        self.nonce = os.urandom(16)
        self.authed = self.trusted
        self._f = None
        self._part = None
        self._final = None
        self._size = 0
        self._sha = None
        self._pos = 0
        self._frames = 0
        self._resync = False
        self._finishing = False      # FINISH was answered: the board is about to reset (see _finish)
        self._seen = self._clock()

    def disconnect(self):
        """The link is gone: delete a half-written .part file."""
        self._abort_file()
        self.authed = self.trusted

    def set_mtu(self, mtu):
        """Remembers the negotiated ATT MTU (maximum write = MTU - 3)."""
        self.max_frame = max(20, mtu - 3)

    def poll(self):
        """Aborts a transfer that has been silent for TIMEOUT_MS (called on every frame and by the transport's step())."""
        if self._f is not None and ticks_diff(self._clock(), self._seen) > TIMEOUT_MS:
            self._abort_file()

    # ---- replies ----
    def _reply(self, ftype, payload=b""):
        self._send(frame(ftype, payload))

    def _error(self, code, extra=b""):
        self._reply(ERROR, bytes([code]) + extra)

    def console(self, data):
        """Forwards program output to the host (only after authentication). Returns True when sent."""
        if not self.authed:
            return False
        self._reply(CONSOLE, data)
        return True

    # ---- input ----
    def feed(self, data):
        """Takes bytes written by the host; handles every complete frame."""
        self.poll()
        self._seen = self._clock()
        if self.trusted:
            self._buf = bytearray()      # message boundaries are frame boundaries
        self._buf += data
        while len(self._buf) >= 2:
            n = self._buf[0] | (self._buf[1] << 8)
            if n < 1 or n > MAX_FRAME_LEN:
                self._buf = bytearray()
                self._error(E_BAD)
                return
            if len(self._buf) < 2 + n:
                return
            body = bytes(self._buf[2:2 + n])
            self._buf = self._buf[2 + n:]
            self._dispatch(body[0], body[1:])

    def _dispatch(self, ftype, p):
        """Runs one command."""
        if ftype == HELLO:
            return self._hello()
        if ftype == PING:
            return self._reply(PING + OK)
        if ftype == AUTH:
            return self._auth(p)
        if not self.authed:
            return self._error(E_AUTH)
        if self._finishing and ftype != FINISH:
            return self._error(E_STATE)          # the board is about to reset: no further writes, no half-written .part files
        handler = {BEGIN: self._begin, MKDIR: self._mkdir, FILE_BEGIN: self._file_begin, DATA: self._data,
                   FILE_END: self._file_end, READ: self._read, STAT: self._stat, FINISH: self._finish,
                   STOP: self._stop}.get(ftype)
        if handler is None:
            return self._error(E_BAD)
        try:
            handler(p)
        except OSError:
            self._abort_file()
            self._error(E_IO)
        except (ValueError, UnicodeError):    # undecodable path text and the like
            self._error(E_BAD)

    # ---- commands ----
    def _hello(self):
        def s(text):
            b = text.encode()[:255]
            return bytes([len(b)]) + b
        info = struct.pack("<BH", PROTO, self.max_frame) + self.nonce + struct.pack("<BI", 0 if self.trusted else 1, self.hooks.free_mem())
        self._reply(HELLO + OK, info + s(self.hooks.runtime_version()) + s(self.hooks.board_id()) + s(self.salt) + s(self.hooks.unique_id()))

    def _auth(self, p):
        if self.trusted:
            return self._reply(AUTH + OK, bytes([1, MAX_FAILS]))     # the transport already authenticated the peer
        if self.locked_at is not None:
            left = LOCK_MS - ticks_diff(self._clock(), self.locked_at)
            if left > 0:
                return self._error(E_LOCKED, struct.pack("<H", (left + 999) // 1000))
            self.locked_at = None
            self.fails = 0
        if same_bytes(p, hmac_sha256(self.pin_key, self.nonce)):
            self.authed = True
            self.fails = 0
            return self._reply(AUTH + OK, bytes([1, MAX_FAILS]))
        self.fails += 1
        if self.fails >= MAX_FAILS:
            self.locked_at = self._clock()
        self._reply(AUTH + OK, bytes([0, max(0, MAX_FAILS - self.fails)]))

    def _begin(self, p):
        self._abort_file()
        self.hooks.stop_program()
        self._reply(BEGIN + OK)

    def _mkdir(self, p):
        path = p.decode()
        if not dir_allowed(path):
            return self._error(E_PATH)
        self.fs.makedirs(path)
        self._reply(MKDIR + OK)

    def _file_begin(self, p):
        if len(p) < 37:
            return self._error(E_BAD)
        path = p[36:].decode()
        if not path_allowed(path):
            return self._error(E_PATH)
        self._abort_file()
        self._size = struct.unpack("<I", p[:4])[0]
        self._want = bytes(p[4:36])
        self._final = path
        self._part = path + ".part"
        self._f = self.fs.open(self._part, "wb")
        self._sha = hashlib.sha256()
        self._pos = 0
        self._frames = 0
        self._resync = False
        self._reply(FILE_BEGIN + OK)

    def _data(self, p):
        if self._f is None:
            return self._error(E_STATE)
        if len(p) < 8:
            return self._error(E_BAD)
        offset, crc = struct.unpack("<II", p[:8])
        chunk = p[8:]
        if offset != self._pos:
            if not self._resync:        # report once; later frames are dropped until the sender is back in line
                self._resync = True
                self._error(E_OFFSET, struct.pack("<I", self._pos))
            return
        if crc32(chunk) != crc or self._pos + len(chunk) > self._size:
            self._resync = True         # always reported: this frame sits at the expected offset, so a damaged retry must not hang the sender
            self._error(E_CRC, struct.pack("<I", self._pos))
            return
        if self._resync:                # back in line: the sender counts its acknowledge window from here
            self._resync = False
            self._frames = 0
        self._f.write(chunk)
        self._sha.update(chunk)
        self._pos += len(chunk)
        self._frames += 1
        if not chunk or self._frames % self.window == 0:
            self._reply(DATA + OK, struct.pack("<I", self._pos))

    def _file_end(self, p):
        if self._f is None:
            return self._error(E_STATE)
        self._f.close()
        self._f = None
        if self._pos != self._size or not same_bytes(self._sha.digest(), self._want):
            self.fs.remove(self._part)
            self._part = None
            return self._error(E_SHA)
        self.fs.replace(self._part, self._final)
        self._part = None
        self._reply(FILE_END + OK)

    def _read(self, p):
        path = p.decode()
        if not path_allowed(path):
            return self._error(E_PATH)
        if not self.fs.exists(path):
            return self._error(E_NOENT)
        limit = min(READ_MAX, self.max_frame - 3) if self.trusted else READ_MAX     # the reply must fit one message
        with self.fs.open(path, "rb") as f:
            self._reply(READ + OK, f.read(limit))

    def _stat(self, p):
        path = p.decode()
        if not path_allowed(path):
            return self._error(E_PATH)
        if not self.fs.exists(path):
            return self._reply(STAT + OK, bytes([0]) + b"\x00" * 36)
        size, digest = self.fs.stat(path)
        self._reply(STAT + OK, bytes([1]) + struct.pack("<I", size) + digest)

    def _finish(self, p):
        if self._finishing:                      # a repeated FINISH (lossy link): same reply, the pending reset is not postponed
            return self._reply(FINISH + OK)
        self._abort_file()
        self._finishing = True                   # from now on only FINISH is accepted until the board has reset
        self._reply(FINISH + OK)
        self.hooks.reset()

    def _stop(self, p):
        self.hooks.request_stop()
        self._reply(STOP + OK)

    # ---- helpers ----
    def _abort_file(self):
        """Closes and deletes an unfinished .part file."""
        if getattr(self, "_f", None) is not None:
            try:
                self._f.close()
            except OSError:
                pass
            self._f = None
        if getattr(self, "_part", None):
            self.fs.remove(self._part)
            self._part = None
