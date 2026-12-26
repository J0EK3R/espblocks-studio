# test_bridge.py - the radio stick: serial framing (CRC, resync, Ctrl-C exit) and the relay between a fake serial port
# and a target board on a fake ESP-NOW air.
import json
import struct
import support
import fake_espnow
import host_sim
from espbits_test_helpers import tmp_root

MASTER = bytes(range(32))
TARGET_MAC = bytes.fromhex("a1b2c3d4e5f6")
STICK_MAC = bytes.fromhex("0102030405ff")


class FakeSerial:
    """The USB port seen from the stick: `incoming` is what the editor wrote, `out` collects what the stick wrote."""

    def __init__(self):
        self.incoming = bytearray()
        self.out = bytearray()
        self.closed = False

    def read(self):
        data = bytes(self.incoming)
        self.incoming[:] = b""
        return data

    def write(self, data):
        self.out += data

    def close(self):
        self.closed = True


def _parse(buf):
    from espbits import _bridge
    return _bridge.Parser().feed(bytes(buf))


def _rig(target_on=True, target_channel=6):
    """Fresh runtime; a target started through _xport on `target_channel`, a bridge on its own core."""
    support.fresh()
    from espbits import _enowcore, _xport, _console, _enow, _bridge
    _console.reset()
    air = fake_espnow.Air()
    target = air.add(TARGET_MAC, channel=target_channel)
    stick = air.add(STICK_MAC, channel=1)
    root = tmp_root()
    transport = None
    if target_on:
        _enowcore._core = _enowcore.Core(target)
        with open(root + "/espnow.json", "w") as f:
            f.write(json.dumps({"enabled": True, "board": "iotbit", "name": "Desk 3", "key": MASTER.hex(), "rfchan": target_channel}))
        _enow._urandom = lambda n: b"\x00" * n
        transport = _xport.start_all(root, threaded=False)[0]
    core = _enowcore.Core(stick)
    core.ensure(1)
    ser = FakeSerial()
    bridge = _bridge.Bridge(core, ser.write, "v1")
    ticks = [0]

    def sleep(ms):
        """Advances the fake clock and lets the target run (it has no thread here)."""
        ticks[0] += ms
        if transport:
            transport.step(ticks[0])
    _bridge._sleep_ms = sleep
    _bridge._ticks_ms = lambda: ticks[0]
    return dict(bridge=bridge, ser=ser, transport=transport, air=air, core=core, ticks=ticks, root=root, bridge_mod=_bridge)


def _send(r, ftype, payload=b""):
    r["bridge"].feed(r["bridge_mod"].encode(ftype, payload))
    out = _parse(r["ser"].out)
    r["ser"].out[:] = b""
    return out


def test_frame_codec_resyncs_after_garbage_and_drops_bad_crc():
    support.fresh()
    from espbits import _bridge
    f = _bridge.encode(4, b"hello")
    bad = bytearray(f)
    bad[-1] ^= 1
    p = _bridge.Parser()
    got = p.feed(b"\x00junk\xe5" + bytes(bad) + b"\xe5\xb1\xff\xff" + f[:6])
    assert got == [] and p.bad == 2
    assert p.feed(f[6:]) == [(4, b"hello")]
    assert p.feed(f + f) == [(4, b"hello")] * 2


def test_three_ctrl_c_outside_a_frame_leave_the_role_but_not_inside_a_payload():
    support.fresh()
    from espbits import _bridge
    p = _bridge.Parser()
    assert p.feed(_bridge.encode(4, b"\x03\x03\x03\x03")) == [(4, b"\x03\x03\x03\x03")] and not p.exit_requested
    p.feed(b"\x03\x03")
    assert not p.exit_requested
    p.feed(b"\x03")
    assert p.exit_requested


def test_hello_reports_role_channel_mac_and_version():
    r = _rig(target_on=False)
    (typ, p), = _send(r, 1)
    assert typ == 0x81 and p[0] == 1 and p[2] == 1 and p[3:9] == STICK_MAC and p[9:] == b"v1"


def test_scan_finds_the_board_on_any_channel_and_forwards_verifiable_beacons():
    r = _rig(target_channel=11)
    out = _send(r, 2, bytes((1, 5)))
    beacons = [p for t, p in out if t == 0xA1]
    assert out[-1] == (0x82, b"\x01") and len(beacons) == 1
    mac, rssi, ch, body = beacons[0][:6], struct.unpack("<b", beacons[0][6:7])[0], beacons[0][7], beacons[0][8:]
    assert mac == TARGET_MAC and ch == 11 and rssi == -50
    from espbits import _seccha
    assert body[-16:] == _seccha.beacon_tag(MASTER, TARGET_MAC.hex(), body[:-16])
    assert r["core"].channel() == 1                                       # the stick went home again


def test_scan_without_boards_reports_done_only():
    r = _rig(target_on=False)
    out = _send(r, 2, bytes((2, 5)))
    assert out == [(0x82, b"\x02")]


def test_open_tx_and_rx_relay_a_full_secure_session():
    r = _rig(target_channel=9)
    from espbits import _bleproto as bp
    assert _send(r, 3, TARGET_MAC + bytes((9,))) == [(0x83, b"\x09")]
    h = host_sim.HostChannel(MASTER, TARGET_MAC.hex(), cn=b"\x05" * 16)

    def talk(msg):
        """TX to the target and collect the answers relayed back."""
        out = _send(r, 4, TARGET_MAC + msg)
        assert out and out[0][0] == 0x84 and out[0][1][6] == 1
        r["transport"].step(r["ticks"][0] + 1)
        r["bridge"].pump()
        got = _parse(r["ser"].out)
        r["ser"].out[:] = b""
        return [p[7:] for t, p in got if t == 0xA0]
    (hs2,) = talk(h.hs1())
    assert h.on_reply(hs2) == "hs2"
    (reply,) = talk(h.seal(bp.frame(bp.HELLO)))
    assert host_sim.frames(h.open(reply))[0][0] == 0x81


def test_tx_retries_a_failed_unicast_and_reports_the_result():
    r = _rig()
    _send(r, 3, TARGET_MAC + bytes((6,)))
    r["air"].radios[1].esp.send_failures = 2
    (typ, p), = _send(r, 4, TARGET_MAC + b"x" * 30)
    assert typ == 0x84 and p[6:] == bytes((1, 3))
    r["air"].radios[1].esp.send_failures = 5
    (typ, p), = _send(r, 4, TARGET_MAC + b"x" * 30)
    assert p[6:] == bytes((0, 3))


def test_bad_requests_are_answered_with_an_error_and_exit_stops_the_loop():
    r = _rig(target_on=False)
    assert _send(r, 3, TARGET_MAC + bytes((99,)))[0][0] == 0xFF
    assert _send(r, 6, bytes((0,)))[0][0] == 0xFF
    assert _send(r, 0x55)[0][0] == 0xFF
    assert _send(r, 4, b"\x01")[0][0] == 0xFF
    assert r["bridge"].running
    assert _send(r, 7) == [(0x87, b"")] and not r["bridge"].running


def test_run_loop_ends_on_exit_and_gives_the_port_back():
    r = _rig(target_on=False)
    ser = FakeSerial()
    ser.incoming += r["bridge_mod"].encode(7)
    r["bridge_mod"].run({"rfchan": 1}, io=ser, core=r["core"])
    assert ser.closed and _parse(ser.out) == [(0x87, b"")]


def test_boot_runs_the_stick_instead_of_the_program_and_safe_mode_wins():
    support.fresh()
    import sys
    import machine
    sys.modules.pop("program", None)
    from espbits import boot, _trace, _bridge, _sched
    root = tmp_root()
    calls = []
    _bridge.run = lambda cfg, io=None, core=None: calls.append(cfg)
    boot.bridge_config = lambda: {"enabled": True}
    boot.run()
    assert calls == [{"enabled": True}] and _trace.sink == []              # the program did not run
    machine.Pin.levels[2] = 0                                              # button B: safe mode, no stick
    calls[:] = []
    boot.run()
    assert calls == []


def test_serial_io_switches_ctrl_c_off_and_restores_it_on_close_and_on_errors():
    import sys
    r = _rig(target_on=False)
    _bridge = r["bridge_mod"]
    calls = []

    class FakeMicropython:
        @staticmethod
        def kbd_intr(c):
            calls.append(c)

    class FakePoll:
        POLLIN = 1

        @staticmethod
        def poll():
            return type("P", (), {"register": lambda self, *a: None, "poll": lambda self, t: []})()

    saved = sys.modules.get("micropython")
    saved_select = sys.modules.get("select")
    sys.modules["micropython"] = FakeMicropython
    sys.modules["select"] = FakePoll
    try:
        io = _bridge.SerialIO()
        assert calls == [-1]
        io.close()
        io.close()                                   # a second close does nothing
        assert calls == [-1, 3]

        class BoomIO(_bridge.SerialIO):
            def read(self):
                raise KeyboardInterrupt

        calls[:] = []
        try:
            _bridge.run({}, io=BoomIO(), core=r["core"])
        except KeyboardInterrupt:
            pass
        assert calls == [-1, 3]                      # restored on the KeyboardInterrupt path too
    finally:
        for name, old in (("micropython", saved), ("select", saved_select)):
            if old is not None:
                sys.modules[name] = old
            else:
                sys.modules.pop(name, None)


def test_scan_sweeps_are_clamped():
    r = _rig(target_on=False)
    seen = []
    r["core"].set_channel = lambda ch: seen.append(ch)
    r["core"].channel = lambda: 1
    r["bridge"]._scan(255, 1)
    assert len(seen) == 13 * r["bridge_mod"].MAX_SWEEPS + 1      # sweeps plus the return to the home channel
