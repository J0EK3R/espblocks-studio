# test_ble.py - the Bluetooth transport plugin (runtime/espbits/_ble.py, started through _xport) against a fake `bluetooth`
# module: opt-in config, advertising, GATT registration, MTU, notification chunking, console tee, failure isolation.
import hashlib
import os
import sys
import struct
import support
import fake_bluetooth
from espbits_test_helpers import tmp_root

SALT = "ab12"
PIN_KEY = hashlib.sha256(SALT.encode() + b"123456").digest()


def _setup(config=None, board="iotbit"):
    """Fresh runtime, fake radio, a temp root holding /ble.json (config=None = no file). Returns (_ble, root)."""
    support.fresh()
    fake_bluetooth.BLE.instances[:] = []
    sys.modules["bluetooth"] = fake_bluetooth
    root = tmp_root()
    if config is not None:
        cfg = {"enabled": True, "board": board, "salt": SALT, "pin_hash": "".join("%02x" % b for b in PIN_KEY)}
        cfg.update(config)
        with open(root + "/ble.json", "w") as f:
            import json
            f.write(json.dumps(cfg))
    from espbits import _ble, _console
    _console.reset()
    return _ble, root


def _start(root):
    """Starts the enabled transports without the service thread and returns the BLE service (None = off)."""
    from espbits import _xport
    started = _xport.start_all(root, threaded=False)
    return started[0] if started else None


def _frame(t, payload=b""):
    return struct.pack("<HB", len(payload) + 1, t) + payload


def _stream(ble):
    """All notified bytes so far as one stream (the client re-assembles frames)."""
    return b"".join(n[2] for n in ble.notifications)


def _login(ble, rx):
    ble.fire(1, (1, 0, b"\x00" * 6))
    ble.write(rx, _frame(0x01))
    hello = _stream(ble)
    nonce = hello[6:22]
    ble.notifications[:] = []
    from espbits import _bleproto
    ble.write(rx, _frame(0x02, _bleproto.hmac_sha256(PIN_KEY, nonce)))
    assert _stream(ble) == _frame(0x82, bytes([1, 5]))
    ble.notifications[:] = []


def test_off_without_config_or_when_disabled():
    _ble, root = _setup(None)
    assert _start(root) is None
    _ble, root = _setup({"enabled": False})
    assert _start(root) is None
    _ble, root = _setup({"pin_hash": ""})
    assert _start(root) is None
    assert fake_bluetooth.BLE.instances == []        # the radio was never even created


def test_broken_config_is_ignored():
    _ble, root = _setup(None)
    with open(root + "/ble.json", "w") as f:
        f.write("{not json")
    assert _start(root) is None


def test_board_without_ble_and_missing_module_are_silent_noops():
    _ble, root = _setup({}, board="webbitv2")
    assert _start(root) is None
    _ble, root = _setup({})
    del sys.modules["bluetooth"]
    saved = sys.path[:]
    sys.path[:] = [p for p in sys.path if "fakes" not in p]      # no fake_bluetooth under the name `bluetooth`
    try:
        assert _start(root) is None
    finally:
        sys.path[:] = saved


def test_start_advertises_name_from_mac_and_registers_the_service():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    assert ble.is_active and svc.ble_name == "ESPBlocks-1A2B"
    interval, adv, resp = ble.advertising[-1]
    assert interval == 100000
    assert adv == b"\x02\x01\x06\x0f\x09ESPBlocks-1A2B"
    assert resp[:2] == b"\x11\x07" and resp[2:4] == bytes([0x61, 0x6f]) and resp[-2:] == bytes([0xb1, 0xe5])
    (svc_uuid, chars), = ble.services
    assert svc_uuid.text == _ble.SERVICE_UUID and [c[0].text for c in chars] == [_ble.RX_UUID, _ble.TX_UUID]
    assert chars[0][1] == 0x08 and chars[1][1] == 0x10      # write / notify
    assert ble.buffers[svc.rx] == (512, True)
    assert ble.config_values["mtu"] == 247


def test_reconnect_advertising_and_full_session():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    n_adv = len(ble.advertising)
    ble.fire(21, (1, 185))
    _login(ble, svc.rx)
    assert svc.session.authed and svc.session.max_frame == 182
    ble.fire(2, (1, 0, b"\x00" * 6))                       # disconnect
    assert len(ble.advertising) == n_adv + 1 and not svc.session.authed
    # reset after FINISH
    ble.fire(1, (2, 0, b"\x00" * 6))
    assert svc.conn == 2


def test_notifications_are_chunked_to_the_mtu():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    ble.fire(1, (1, 0, b"\x00" * 6))
    ble.write(svc.rx, _frame(0x01))                          # HELLO reply is longer than 20 bytes
    sizes = [len(n[2]) for n in ble.notifications]
    assert len(sizes) > 1 and max(sizes) <= 20
    assert _stream(ble)[2] == 0x81


def test_notify_retries_when_the_stack_is_busy():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    ble.fire(1, (1, 0, b"\x00" * 6))
    ble.notify_failures = 2
    ble.write(svc.rx, _frame(0x30))
    assert _stream(ble) == _frame(0xB0)


def test_writes_merged_by_the_stack_are_all_processed():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    ble.fire(1, (1, 0, b"\x00" * 6))
    ble.write(svc.rx, _frame(0x30) + _frame(0x30))
    assert _stream(ble) == _frame(0xB0) * 2


def test_upload_through_the_glue_writes_the_file_and_resets():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    _login(ble, svc.rx)
    data = b"print(1)\n"
    sha = hashlib.sha256(data).digest()
    from espbits import _bleproto
    ble.write(svc.rx, _frame(0x12, struct.pack("<I", len(data)) + sha + b"/program.py"))
    ble.write(svc.rx, _frame(0x13, struct.pack("<II", 0, _bleproto.crc32(data)) + data))
    ble.write(svc.rx, _frame(0x14))
    with open(root + "/program.py", "rb") as f:
        assert f.read() == data
    import fake_machine
    ble.notifications[:] = []
    from espbits import _xport
    _xport._sleep_ms = lambda ms: None                       # do not wait 300 ms in the test
    ble.write(svc.rx, _frame(0x20))
    assert _stream(ble) == _frame(0xA0)
    assert fake_machine._resets == [1]


def test_console_tee_sends_output_only_after_login():
    _ble, root = _setup({})
    from espbits import _console
    calls = []
    _console._dupterm = lambda stream, slot=0: calls.append((stream, slot))
    svc = _start(root)
    stream, slot = calls[0]
    assert slot == 1
    ble = fake_bluetooth.BLE.instances[0]
    ble.fire(1, (1, 0, b"\x00" * 6))
    assert stream.write(b"before login\n") == 13
    svc.step(0)
    assert ble.notifications == []                           # nothing leaks to an unauthenticated client
    _login(ble, svc.rx)
    stream.write(b"hello\n")
    svc.step(0)
    assert _stream(ble) == _frame(0xC0, b"hello\n")         # and the earlier output was dropped, not queued
    assert stream.readinto(bytearray(4)) is None


def test_console_output_is_split_to_the_mtu():
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    _login(ble, svc.rx)
    from espbits import _console
    _console._Tee().write(b"x" * 100)
    svc.step(0)
    sizes = [len(n[2]) for n in ble.notifications]
    assert max(sizes) <= 20
    stream = _stream(ble)
    got = b""
    while stream:
        n = stream[0] | (stream[1] << 8)
        assert stream[2] == 0xC0
        got += stream[3:2 + n]
        stream = stream[2 + n:]
    assert got == b"x" * 100


def test_boot_continues_when_a_transport_start_fails():
    support.fresh()
    sys.modules.pop("program", None)
    from espbits import boot, _xport, _sched, _trace
    _sched.pump = lambda duration_ms=None: _trace.rec("pump")

    def broken(root="", threaded=True):
        raise RuntimeError("radio on fire")
    _xport.start_all = broken
    boot.run()
    assert _trace.sink == [["program-ran"], ["pump"]]


def test_boot_starts_transports_also_in_safe_mode():
    support.fresh()
    sys.modules.pop("program", None)
    import machine
    from espbits import boot, _xport
    order = []
    _xport.start_all = lambda root="", threaded=True: order.append("transports")
    machine.Pin.levels[2] = 0                  # button B: safe mode
    boot.run()
    assert order == ["transports"]


def test_a_failing_transport_does_not_stop_the_others():
    _ble, root = _setup({})
    from espbits import _xport
    seen = []

    class Boom(_xport.Transport):
        name = "espnow"

        def start(self, host):
            raise RuntimeError("no radio")
    _xport.register("espnow", lambda cfg, r: Boom())
    with open(root + "/espnow.json", "w") as f:
        f.write('{"enabled": true, "board": "iotbit"}')
    started = _xport.start_all(root, threaded=False)
    assert [t.name for t in started] == ["ble"]


def _rig_with_service_thread(root):
    """The BLE service plus a Runner that counts as running but has no thread: the test calls step_all() itself."""
    from espbits import _xport
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    _xport._runner = _xport.Runner([svc])
    _xport._runner.running = True
    return _xport, svc, ble


def test_finish_is_answered_before_the_chip_resets():
    """Task 232 regression: the real stack answers a write only after its handler returned, so the handler must not reset the
    chip. FINISH therefore only schedules the reset; the service thread does it 300 ms later."""
    import fake_machine
    _ble, root = _setup({})
    _xport, svc, ble = _rig_with_service_thread(root)
    ble.fire(1, (1, 0, b"\x00" * 6))
    _login(ble, svc.rx)
    assert ble.write(svc.rx, _frame(0x20)) is True                 # the write response was sent
    assert _stream(ble) == _frame(0xA0) and fake_machine._resets == []
    now = _xport.ticks_ms()
    _xport.ticks_ms = lambda: now + 100
    _xport._runner.step_all()
    assert fake_machine._resets == []                              # not yet: the reply needs time to leave the radio
    _xport.ticks_ms = lambda: now + _xport.RESET_DELAY_MS + 50
    _xport._runner.step_all()
    assert fake_machine._resets == [1] and ble.unanswered_writes == 0
    _xport._runner.step_all()
    assert fake_machine._resets == [1]                             # only once


def test_finish_without_a_service_thread_resets_in_place():
    """No thread (direct use): the old blocking path stays, nothing is lost."""
    import fake_machine
    _ble, root = _setup({})
    svc = _start(root)
    ble = fake_bluetooth.BLE.instances[0]
    from espbits import _xport
    slept = []
    _xport._sleep_ms = slept.append
    ble.fire(1, (1, 0, b"\x00" * 6))
    _login(ble, svc.rx)
    assert ble.write(svc.rx, _frame(0x20)) is False                # reset inside the handler = unanswered write on a real stack
    assert slept == [_xport.RESET_DELAY_MS] and fake_machine._resets == [1]
