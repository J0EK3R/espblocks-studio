# test_wifiup.py - the MQTT relay upload transport (_wifiup.py) against an in-memory broker: retained presence and last
# will, handshake and a full upload through the REAL protocol session, replay / wrong key, BUSY, reconnect with back-off,
# `.part` cleanup on broker loss, shared WLAN rules and failure isolation.
import json
import support
import fake_mqtt_broker
import fake_network
import host_sim
from espbits_test_helpers import tmp_root

MASTER = bytes(range(32))
BID = "a1b2c3d4e5f6"
BASE = "espblocks/1a2b3c4d/" + BID + "/"


def _rig(extra=None, users=None, board="iotbit", free=None):
    """Fresh runtime, a broker and the transport started through _xport. Returns a dict (t = transport, got = res messages)."""
    support.fresh()
    from espbits import _xport, _console, _wifiup, wifi
    if free is not None:
        _wifiup._mem_free = lambda: free
    _console.reset()
    broker = fake_mqtt_broker.Broker(users)
    _wifiup._factory = broker.transport
    root = tmp_root()
    cfg = {"enabled": True, "board": board, "name": "Desk 3", "ssid": "home", "password": "pw", "host": "broker", "port": 1883,
           "user": "", "pass": "", "root": "espblocks", "channel": "1a2b3c4d", "key": MASTER.hex()}
    cfg.update(extra or {})
    with open(root + "/mqtt.json", "w") as f:
        f.write(json.dumps(cfg))
    started = _xport.start_all(root, threaded=False)
    got = []
    broker.hooks.append(lambda topic, payload: got.append(payload) if topic == BASE + "res" else None)
    return dict(broker=broker, t=started[0] if started else None, root=root, got=got, wifi=wifi, xport=_xport, up=_wifiup,
                clock=[1000])


def _step(r, ms=5):
    """Advances the fake clock and runs one service round."""
    r["clock"][0] += ms
    r["t"].step(r["clock"][0])


def _up(r):
    """Steps until the transport is in the RUN state."""
    for _ in range(5):
        _step(r)
    assert r["t"].state == r["up"].ST_RUN


def _exists(path):
    import os
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _connect(r):
    """Handshake. Returns the HostChannel (the editor)."""
    h = host_sim.HostChannel(MASTER, BID, cn=b"\x09" * 16)
    r["got"][:] = []
    r["broker"].inject(BASE + "req", h.hs1())
    _step(r)
    assert h.on_reply(r["got"][-1]) == "hs2"
    return h


def _send(r, h, frame):
    r["broker"].inject(BASE + "req", h.seal(frame))
    _step(r)


def _replies(r, h):
    out = []
    for m in r["got"]:
        plain = h.open(m)
        if plain is not None:
            out += host_sim.frames(plain)
    r["got"][:] = []
    return out


def test_wifi_comes_first_then_the_broker_and_the_retained_presence():
    r = _rig()
    r["wifi"]._station().connect_makes_link = False
    r["wifi"]._sta.link_up = False
    _step(r)
    assert r["t"].state == r["up"].ST_WIFI and r["broker"].conns == []
    r["wifi"]._sta.link_up = True
    _up(r)
    body, retain = r["broker"].retained[BASE + "hello"]
    info = json.loads(body)
    assert info["online"] is True
    from espbits import _seccha
    data, tag = bytes.fromhex(info["body"]), bytes.fromhex(info["tag"])
    assert tag == _seccha.beacon_tag(MASTER, BID, data) and data[2:8] == b"Desk 3"
    assert _seccha.beacon_tag(bytes(32), BID, data) != tag
    assert fake_network.WLAN.instances[0].connect_calls[0] == ("home", "pw")


def test_foxbit_runs_the_transport_and_announces_board_code_4():
    r = _rig(board="foxbit")
    _up(r)
    import json as _json
    info = _json.loads(r["broker"].retained[BASE + "hello"][0])
    assert bytes.fromhex(info["body"])[0] == 4


def test_last_will_turns_the_presence_offline_when_the_connection_dies():
    r = _rig()
    _up(r)
    r["broker"].lost(r["broker"].conns[0])
    assert json.loads(r["broker"].retained[BASE + "hello"][0]) == {"online": False}


def test_board_subscribes_only_to_its_req_topic():
    r = _rig()
    _up(r)
    assert r["broker"].conns[0].subs == [BASE + "req"]


def test_full_upload_through_the_real_session_and_reset():
    r = _rig()
    _up(r)
    h = _connect(r)
    import fake_machine
    from espbits import _bleproto as bp
    r["xport"]._sleep_ms = lambda ms: None
    _send(r, h, bp.frame(bp.HELLO))
    (typ, hello), = _replies(r, h)
    assert typ == 0x81 and hello[19] == 0                                           # no PIN needed
    import struct
    assert struct.unpack("<H", hello[1:3])[0] == 600
    _send(r, h, bp.frame(bp.BEGIN))
    assert _replies(r, h) == [(0x90, b"")]
    data = b"print('hi')\n" * 200
    for f in host_sim.file_frames("/program.py", data, chunk=549):
        _send(r, h, f)
    rep = _replies(r, h)
    assert rep[-1] == (0x94, b"")
    with open(r["root"] + "/program.py", "rb") as f:
        assert f.read() == data
    _send(r, h, bp.frame(bp.FINISH))
    assert _replies(r, h) == [(0xA0, b"")] and fake_machine._resets == [1]
    assert max(len(m) for m in r["got"] or [b""]) <= 700


def test_replayed_wrong_key_and_foreign_messages_get_no_reaction():
    r = _rig()
    _up(r)
    h = _connect(r)
    from espbits import _bleproto as bp
    env = h.seal(bp.frame(bp.PING))
    r["broker"].inject(BASE + "req", env)
    _step(r)
    assert len(_replies(r, h)) == 1
    r["broker"].inject(BASE + "req", env)                                           # recorded message again
    r["broker"].inject(BASE + "req", b"\x01\x03" + b"\x00" * 30)
    r["broker"].inject(BASE + "res", b"anything")                                   # not subscribed: ignored
    other = host_sim.HostChannel(bytes(32), BID)
    r["broker"].inject(BASE + "req", other.hs1())
    _step(r)
    assert _replies(r, h) == [] and r["got"] == []


def test_second_editor_gets_busy():
    r = _rig()
    _up(r)
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.PING))
    h2 = host_sim.HostChannel(MASTER, BID, cn=b"\x0a" * 16)
    r["got"][:] = []
    r["broker"].inject(BASE + "req", h2.hs1())
    _step(r)
    assert h2.on_reply(r["got"][-1]) == "busy"


def test_broker_loss_aborts_the_part_file_and_the_transport_reconnects_with_back_off():
    r = _rig()
    _up(r)
    h = _connect(r)
    from espbits import _bleproto as bp
    _send(r, h, bp.frame(bp.BEGIN))
    frames = host_sim.file_frames("/program.py", b"z" * 2000, chunk=500)
    _send(r, h, frames[0])
    _send(r, h, frames[1])
    assert _exists(r["root"] + "/program.py.part")
    r["broker"].kill_all()
    _step(r)                                                                         # keep-alive tick sees the dead link
    for _ in range(3):
        _step(r)
    assert not _exists(r["root"] + "/program.py.part") and not _exists(r["root"] + "/program.py")
    assert r["t"].state == r["up"].ST_BROKER
    _step(r, 6000)                                                                   # back-off over: reconnect
    assert r["t"].state == r["up"].ST_RUN
    assert json.loads(r["broker"].retained[BASE + "hello"][0])["online"] is True


def test_refused_broker_backs_off_and_never_raises():
    r = _rig(users={"u": "p"})
    for _ in range(4):
        _step(r)
    assert r["t"].state == r["up"].ST_BROKER and r["t"].backoff == 2 * r["up"].BACKOFF_MIN_MS
    r2 = _rig(extra={"user": "u", "pass": "p"}, users={"u": "p"})
    _up(r2)


def test_wifi_loss_returns_to_the_wifi_state():
    r = _rig()
    _up(r)
    r["wifi"]._sta.link_up = False
    _step(r)
    assert r["t"].state == r["up"].ST_WIFI and r["t"].client is None
    r["wifi"]._sta.link_up = True
    _step(r)
    _step(r, 6000)
    _step(r)
    assert r["t"].state == r["up"].ST_RUN


def test_low_memory_keeps_wifi_and_service_off_without_failing():
    r = _rig(free=1000)
    for _ in range(3):
        _step(r)
    assert r["t"].state == r["up"].ST_WIFI and r["broker"].conns == [] and not r["t"].wifi_up
    assert fake_network.WLAN.instances == []                                          # the WiFi driver was never started
    r["up"]._mem_free = lambda: 100000                                                # memory is back: the next retry starts it
    _step(r, r["up"].BACKOFF_MAX_MS + 10)
    _up(r)


def test_no_connect_attempt_while_another_transport_has_a_session():
    r = _rig()
    other = type("Other", (), {"connected": lambda self: True})()
    r["xport"]._started.append(other)
    for _ in range(4):
        _step(r)
    assert r["t"].state == r["up"].ST_BROKER and r["broker"].conns == []                                                    # waits: BLE / ESP-NOW session in progress
    r["xport"]._started.remove(other)
    _step(r)
    assert r["t"].state == r["up"].ST_RUN


def test_refused_subscription_ends_the_attempt_and_is_reported():
    r = _rig()
    r["broker"].deny.append(BASE + "req")
    for _ in range(4):
        _step(r)
    assert r["t"].state == r["up"].ST_BROKER and r["t"].client is None               # dropped, back-off before the next attempt


def test_console_goes_to_the_host_only_while_a_session_is_established():
    r = _rig()
    _up(r)
    tee = r["up"]._xport._console._Tee()
    tee.write(b"nobody listens\n")
    _step(r)
    h = _connect(r)
    _send(r, h, b"\x01\x00\x30")                                                   # PING: session established
    _replies(r, h)
    tee.write(b"hello\n")
    _step(r)
    assert _replies(r, h) == [(0xC0, b"hello\n")]


def test_default_network_is_shared_with_the_program():
    r = _rig()
    _up(r)
    wifi = r["wifi"]
    sta = fake_network.WLAN.instances[0]
    assert wifi.connect("other", "x") is True and sta.connect_calls[-1] == ("other", "x")
    wifi.disconnect()
    import time
    wifi._last_try = time.ticks_add(time.ticks_ms(), -6000)
    wifi.poll()
    assert sta.connect_calls[-1] == ("home", "pw")                                   # the upload network is joined again


def test_transports_gating_incomplete_config_and_board_without_support():
    r = _rig(extra={"key": "00"})
    assert r["t"] is None
    r = _rig(extra={"channel": "a/b"})
    assert r["t"] is None
    r = _rig(extra={"ssid": ""})
    assert r["t"] is None
    r = _rig(board="no_such_board")
    assert r["t"] is None


def test_config_files_with_secrets_cannot_be_read_or_written_over_the_protocol():
    support.fresh()
    from espbits import _bleproto as bp
    for path in ("/mqtt.json", "/espnow.json", "/ble.json", "/bridge.json", "/lib/espbits/../../mqtt.json"):
        assert bp.path_allowed(path) is False
