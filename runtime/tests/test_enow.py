# test_enow.py - the ESP-NOW upload transport (_enow.py) on a fake air: probe / beacon, authenticated discovery,
# a full upload through the REAL protocol session, faults, BUSY, console, timeouts and failure isolation.
import json
import struct
import support
import fake_espnow
import host_sim
from espbits_test_helpers import tmp_root

MASTER = bytes(range(32))
TARGET_MAC = bytes.fromhex("a1b2c3d4e5f6")
STICK_MAC = bytes.fromhex("0102030405ff")
BID = "a1b2c3d4e5f6"


def _rig(board="iotbit", extra=None, free=None):
    """Fresh runtime, an air with a target (started through _xport) and a bare 'stick' radio. Returns a dict."""
    support.fresh()
    from espbits import _enowcore, _xport, _console, _enow
    _console.reset()
    air = fake_espnow.Air()
    target = air.add(TARGET_MAC, channel=6)
    stick = air.add(STICK_MAC, channel=6)
    _enowcore._core = _enowcore.Core(target)
    stick_core = _enowcore.Core(stick)
    stick_core.ensure(6)
    root = tmp_root()
    cfg = {"enabled": True, "board": board, "name": "Desk 3", "key": MASTER.hex(), "rfchan": 6}
    cfg.update(extra or {})
    with open(root + "/espnow.json", "w") as f:
        f.write(json.dumps(cfg))
    _enow._urandom = lambda n: b"\x00" * n                      # no jitter
    # without a BLE config only ESP-NOW starts
    started = _xport.start_all(root, threaded=False)
    t = started[0] if started else None
    return dict(air=air, target=target, stick=stick, core=stick_core, root=root, t=t, xport=_xport, enow=_enow,
                console=_console)


def _tx(r, mac, kind, body):
    """The stick sends one upload packet."""
    r["core"].send(mac, bytes((0xE5, kind)) + body)


def _rx(r):
    """Packets the stick received: [(mac, kind, body)]."""
    r["core"].poll()
    return [(m, p[1], p[2:]) for m, p, _ in r["core"].take(0xE5)]


def _exists(path):
    """True when the file exists (os.path is missing on the MicroPython unix port)."""
    import os
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _step(r, now=1000):
    r["t"].step(now)


def _connect(r):
    """Handshake + first DATA. Returns the HostChannel."""
    h = host_sim.HostChannel(MASTER, BID, cn=b"\x09" * 16)
    _tx(r, TARGET_MAC, 3, h.hs1())
    _step(r)
    (mac, kind, body), = _rx(r)
    assert kind == 3 and h.on_reply(body) == "hs2"
    return h


def _send(r, h, frame):
    _tx(r, TARGET_MAC, 3, h.seal(frame))
    _step(r)


def _replies(r, h):
    out = []
    for mac, kind, body in _rx(r):
        plain = h.open(body)
        if plain is not None:
            out += host_sim.frames(plain)
    return out


def test_probe_is_answered_with_an_authenticated_beacon_and_nothing_unsolicited():
    r = _rig()
    assert r["t"].name == "espnow" and r["core"].channel() == 6
    _step(r)
    assert _rx(r) == []                                         # silent without a probe
    _tx(r, fake_espnow.BROADCAST, 1, struct.pack(">I", 7))
    _step(r)
    (mac, kind, body), = _rx(r)
    assert mac == TARGET_MAC and kind == 2
    from espbits import _seccha
    data, tag = body[:-16], body[-16:]
    assert tag == _seccha.beacon_tag(MASTER, BID, data)
    assert data[0] == 1 and data[2:8] == b"Desk 3" and data[-1] == 6              # iotbit, name, channel
    assert _seccha.beacon_tag(bytes(32), BID, data) != tag                        # another access code cannot verify it


def test_probe_answers_are_delayed_by_the_jitter():
    r = _rig()
    r["enow"]._urandom = lambda n: b"\xff" * n                                    # maximum jitter
    _tx(r, fake_espnow.BROADCAST, 1, struct.pack(">I", 7))
    _step(r, 1000)
    assert _rx(r) == []
    _step(r, 1000 + r["enow"].JITTER_MS)
    assert len(_rx(r)) == 1


def test_default_name_comes_from_the_mac():
    r = _rig(extra={"name": ""})
    _tx(r, fake_espnow.BROADCAST, 1, struct.pack(">I", 1))
    _step(r)
    (mac, kind, body), = _rx(r)
    assert b"ESPBlocks-E5F6" in body


def test_full_upload_through_the_real_session_and_reset():
    r = _rig()
    h = _connect(r)
    import fake_machine
    from espbits import _bleproto as bp
    r["xport"]._sleep_ms = lambda ms: None
    _send(r, h, bp.frame(bp.HELLO))
    (typ, hello), = _replies(r, h)
    assert typ == 0x81 and struct.unpack("<H", hello[1:3])[0] == 200 and hello[19] == 0   # no PIN needed
    _send(r, h, bp.frame(bp.BEGIN))
    assert _replies(r, h) == [(0x90, b"")]
    data = b"print('hi')\n" * 60
    for f in host_sim.file_frames("/program.py", data, chunk=150):
        _send(r, h, f)
    rep = _replies(r, h)
    assert rep[-1] == (0x94, b"") and any(t == 0x93 for t, _ in rep)               # acknowledges + FILE_END ok
    with open(r["root"] + "/program.py", "rb") as f:
        assert f.read() == data
    _send(r, h, bp.frame(bp.FINISH))
    assert _replies(r, h) == [(0xA0, b"")] and fake_machine._resets == [1]


def test_every_message_fits_the_250_byte_limit():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.HELLO))
    _send(r, h, bp.frame(bp.BEGIN))
    for f in host_sim.file_frames("/program.py", b"x" * 1000, chunk=181):
        _send(r, h, f)
    assert max(len(d) for _s, _d, d in r["air"].log) <= 250


def test_lost_data_message_is_reported_and_the_upload_can_resume():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.BEGIN))
    _replies(r, h)
    data = bytes(range(256)) * 3
    frames = host_sim.file_frames("/program.py", data, chunk=100)
    _send(r, h, frames[0])
    _send(r, h, frames[1])
    # frame 2 is lost on the air; frame 3 then arrives out of order
    _send(r, h, frames[3])
    rep = _replies(r, h)
    assert (0xFF, bytes([5]) + struct.pack("<I", 100)) in rep                         # E_OFFSET, board expects 100
    for f in frames[2:]:
        _send(r, h, f)
    assert _replies(r, h)[-1] == (0x94, b"")
    with open(r["root"] + "/program.py", "rb") as f:
        assert f.read() == data


def test_garbage_replay_and_wrong_key_get_no_reaction():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    env = h.seal(bp.frame(bp.PING))
    _tx(r, TARGET_MAC, 3, env)
    _step(r)
    assert len(_replies(r, h)) == 1
    _tx(r, TARGET_MAC, 3, env)                                                         # recorded message sent again
    _tx(r, TARGET_MAC, 3, b"\x01\x03" + b"\x00" * 30)
    _tx(r, TARGET_MAC, 7, b"junk")
    _step(r)
    assert _replies(r, h) == []
    other = host_sim.HostChannel(bytes(32), BID)
    _tx(r, TARGET_MAC, 3, other.hs1())
    _step(r)
    assert _rx(r) == []


def _second_stick(r):
    """A second radio stick (another editor) on the same channel: returns its core."""
    from espbits import _enowcore
    core = _enowcore.Core(r["air"].add(bytes.fromhex("0102030405fe"), channel=6))
    core.ensure(6)
    return core


def test_second_editor_gets_busy_and_a_stale_session_is_taken_over():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.PING))
    _replies(r, h)
    stick2 = _second_stick(r)
    h2 = host_sim.HostChannel(MASTER, BID, cn=b"\x0a" * 16)
    stick2.send(TARGET_MAC, bytes((0xE5, 3)) + h2.hs1())
    _step(r)
    stick2.poll()
    (m, p, _), = stick2.take(0xE5)
    assert h2.on_reply(p[2:]) == "busy"                       # another stick: the running session is protected
    # the first editor went away: after the idle time the second one is accepted and replaces it
    from espbits import _seccha
    r["t"].channel._clock = lambda: _seccha.ticks_ms() + _seccha.SESSION_IDLE_MS + 5
    stick2.send(TARGET_MAC, bytes((0xE5, 3)) + h2.hs1())
    _step(r)
    stick2.poll()
    (m, p, _), = stick2.take(0xE5)
    assert h2.on_reply(p[2:]) == "hs2"
    stick2.send(TARGET_MAC, bytes((0xE5, 3)) + h2.seal(bp.frame(bp.PING)))
    _step(r)
    stick2.poll()
    (m, p, _), = stick2.take(0xE5)
    assert host_sim.frames(h2.open(p[2:])) == [(0xB0, b"")]


def test_same_stick_starts_a_new_session_at_once_after_a_lost_bye():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.PING))
    _replies(r, h)
    # the editor's BYE never arrived; its next upload starts a new handshake from the same stick within the 30 s
    h2 = host_sim.HostChannel(MASTER, BID, cn=b"\x0b" * 16)
    _tx(r, TARGET_MAC, 3, h2.hs1())
    _step(r)
    (m, k, body), = _rx(r)
    assert h2.on_reply(body) == "hs2"                         # no BUSY
    _send(r, h2, bp.frame(bp.PING))
    assert _replies(r, h2) == [(0xB0, b"")]


def test_console_output_reaches_the_host_only_while_connected():
    r = _rig()
    tee = r["console"]._Tee()
    tee.write(b"nobody listens\n")
    _step(r)
    h = _connect(r)
    _send(r, h, b"\x01\x00\x30")                                                         # PING: session established
    _replies(r, h)
    tee.write(b"hello\n")
    _step(r)
    assert _replies(r, h) == [(0xC0, b"hello\n")]


def test_silent_host_ends_the_session_and_removes_the_part_file():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp, _seccha
    _send(r, h, bp.frame(bp.BEGIN))
    _send(r, h, host_sim.file_frames("/program.py", b"abcdef" * 50)[0])
    assert _exists(r["root"] + "/program.py.part")
    clock = [0]
    r["t"].channel._clock = lambda: _seccha.ticks_ms() + _seccha.SESSION_IDLE_MS + 5
    _step(r)
    assert not r["t"].connected() and not _exists(r["root"] + "/program.py.part")


def test_not_started_without_a_key_or_without_memory():
    r = _rig(extra={"key": "00"})
    assert r["t"] is None
    support.fresh()
    from espbits import _enowcore
    _enowcore._mem_free = lambda: 1000
    assert support.raises(MemoryError, _enowcore.Core(fake_espnow.Air().add(TARGET_MAC)).ensure)


def test_webbit_board_may_run_espnow():
    r = _rig(board="webbitv2")
    assert r["t"] is not None


def test_a_packet_the_firmware_pads_to_1468_bytes_is_cut_back_and_still_verifies():
    r = _rig()
    h = _connect(r)
    from espbits import _bleproto as bp
    envelope = h.seal(bp.frame(bp.PING))
    # what the ESP32-S2 returned for about 7 % of the packets: the real one followed by zeros up to 1468 bytes
    padded = bytes((0xE5, 3)) + envelope + b"\x00" * (1468 - 2 - len(envelope))
    r["target"].esp._deliver(STICK_MAC, padded, -40)
    _step(r)
    assert _replies(r, h) == [(0xB0, b"")]


def test_the_first_radio_read_of_a_service_round_waits_a_few_milliseconds():
    r = _rig()
    waits = []
    real = r["target"].esp.recv
    r["target"].esp.recv = lambda t=0: (waits.append(t), real(t))[1]
    _step(r)
    assert waits == [r["enow"].RX_WAIT_MS]                    # one read, nothing queued: no second call


def test_the_beacon_tag_is_computed_once_per_body():
    r = _rig()
    calls = []
    real = r["enow"]._seccha.beacon_tag
    r["enow"]._seccha.beacon_tag = lambda *a: calls.append(1) or real(*a)
    try:
        first = r["t"]._beacon_packet()
        assert r["t"]._beacon_packet() == first
        assert calls == []                                   # start() already computed it
    finally:
        r["enow"]._seccha.beacon_tag = real


def test_a_bad_channel_reading_is_replaced_by_the_last_sane_one():
    r = _rig()
    core = r["stick"] and r["core"]
    assert core.channel() == 6
    r["stick"].sta.channel = 142                    # a reading outside 1..14 (seen once in a beacon on the bench)
    assert core.channel() == 6
    r["stick"].sta.channel = 11                     # a real change is followed
    assert core.channel() == 11
