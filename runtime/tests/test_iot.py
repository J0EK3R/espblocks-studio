# test_iot.py - WiFi state machine, HTTP get and the MQTT blocks (fake network + fake broker).
import time
import support
from test_umqtt import FakeTransport


def _setup():
    support.fresh()
    import network
    from espbits import api, wifi, mqtt, _sched, _umqtt
    return network, api, wifi, mqtt, _sched, _umqtt


def _broker(mqtt, _umqtt):
    """Makes mqtt.py talk to one FakeTransport; returns it."""
    t = FakeTransport()
    t.incoming = b"\x20\x02\x00\x00"
    mqtt._umqtt.SocketTransport = lambda host, port: t
    return t


def test_wifi_connect_reports_state_and_values():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    assert wifi.is_connected() is False and wifi.ip_address() == "" and wifi.rssi() == 0
    assert wifi.connect("home", "secret") is True
    sta = network.WLAN.instances[0]
    assert sta.is_active and sta.connect_calls == [("home", "secret")]
    assert wifi.is_connected() and wifi.ip_address() == "192.168.0.50" and wifi.rssi() == -61
    _sched.stop()


def test_wifi_connect_times_out_without_link():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    wifi.CONNECT_TIMEOUT_MS = 150
    import network as n
    n.WLAN.connect_makes_link = False
    orig = n.WLAN.__init__
    def init(self, i):
        orig(self, i)
        self.connect_makes_link = False
    n.WLAN.__init__ = init
    try:
        assert wifi.connect("home", "x") is False
    finally:
        n.WLAN.__init__ = orig
    _sched.stop()


def test_wifi_reconnects_after_link_loss():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    wifi.connect("home", "secret")
    sta = network.WLAN.instances[0]
    sta.link_up = False
    wifi.poll()
    assert len(sta.connect_calls) == 1                  # retry interval not over yet
    wifi._last_try = time.ticks_add(time.ticks_ms(), -6000)
    wifi.poll()
    assert len(sta.connect_calls) == 2 and sta.link_up
    wifi.disconnect()
    sta.link_up = False
    wifi._last_try = time.ticks_add(time.ticks_ms(), -6000)
    wifi.poll()
    assert len(sta.connect_calls) == 2                  # disconnect() stops reconnecting
    _sched.stop()


def test_http_get_parses_url_and_returns_the_body():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    assert wifi.http_get("http://example.org/") == ""    # not connected
    wifi.connect("home", "x")

    class Sock:
        def __init__(self):
            self.sent = b""
            self.chunks = [b"HTTP/1.0 200 OK\r\nX: y\r\n\r\nhel", b"lo"]
        def send(self, d):
            self.sent += d
        def recv(self, n):
            return self.chunks.pop(0) if self.chunks else b""
        def close(self):
            pass

    sock = Sock()
    seen = []
    wifi._open_socket = lambda host, port: (seen.append((host, port)), sock)[1]
    assert wifi.http_get("http://example.org:8080/a/b?c=1") == "hello"
    assert seen == [("example.org", 8080)]
    assert sock.sent.startswith(b"GET /a/b?c=1 HTTP/1.0\r\nHost: example.org\r\n")
    assert "http://" in support.raises(ValueError, wifi.http_get, "https://example.org/")
    _sched.stop()


def test_mqtt_connect_publish_and_subscription_with_handler():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    t = _broker(mqtt, _umqtt)
    got = []
    mqtt.on_message("home/+/temp", lambda m: got.append(m))      # registered before connecting
    assert mqtt.connect("broker", 1883, "cid") is False           # no WiFi yet
    wifi.connect("home", "x")
    assert mqtt.connect("broker", 1883, "cid") is True
    assert mqtt.is_connected()
    assert t.sent[-1] == b"\x82\x10\x00\x01\x00\x0bhome/+/temp\x00"   # subscribed after connect
    mqtt.publish("home/a", "21")
    assert t.sent[-1] == b"\x30\x0a\x00\x06home/a21"
    t.incoming = b"\x30\x0e\x00\x0bhome/k/temp7"                 # topic len 11 + payload "7"
    time.sleep_ms(25)
    mqtt.poll()
    assert support.wait_for(lambda: got == ["7"])
    _sched.stop()
    assert t.sent[-1] == b"\xe0\x00" and not mqtt.is_connected()   # clean DISCONNECT at program end


def test_mqtt_messages_are_queued_not_lost_while_handler_runs():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    t = _broker(mqtt, _umqtt)
    wifi.connect("home", "x")
    got = []
    mqtt.on_message("t", lambda m: got.append(m))
    mqtt.connect("broker", 1883, "cid")
    pkt = lambda s: b"\x30" + bytes((3 + len(s),)) + b"\x00\x01t" + s
    t.incoming = pkt(b"a") + pkt(b"b") + pkt(b"c")
    for _ in range(3):
        time.sleep_ms(25)
        mqtt.poll()
    assert support.wait_for(lambda: got == ["a", "b", "c"])
    _sched.stop()


def test_mqtt_last_will_and_reconnect_resubscribes():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    t = _broker(mqtt, _umqtt)
    wifi.connect("home", "x")
    mqtt.set_last_will("dev/status", "offline")
    mqtt.on_message("cmd", lambda m: None)
    mqtt.connect("broker", 1883, "cid")
    assert t.sent[0].endswith(b"\x00\x0adev/status\x00\x07offline")
    t2 = FakeTransport()
    t2.incoming = b"\x20\x02\x00\x00"
    mqtt._umqtt.SocketTransport = lambda host, port: t2
    t.readable = lambda: True              # the next poll finds a closed connection
    time.sleep_ms(25)
    mqtt.poll()
    assert not mqtt.is_connected()
    mqtt._last_try = time.ticks_add(time.ticks_ms(), -6000)
    time.sleep_ms(25)
    mqtt.poll()
    assert mqtt.is_connected() and t2.sent[-1] == b"\x82\x08\x00\x01\x00\x03cmd\x00"
    _sched.stop()


def test_mqtt_publish_while_disconnected_is_dropped():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    mqtt.publish("a", "b")                  # prints a warning, must not raise
    assert support.trace() == [["mqtt.publish", "a", "b"]]
    _sched.stop()


def test_topic_filter_matching():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    m = mqtt.matches
    assert m("a/b", "a/b") and not m("a/b", "a/c") and not m("a/b", "a/b/c")
    assert m("a/+/c", "a/x/c") and not m("a/+/c", "a/x/y")
    assert m("a/#", "a/b/c") and m("#", "x")
    _sched.stop()


def test_wifi_default_network_is_joined_again_after_the_program_disconnects():
    network, api, wifi, mqtt, _sched, _umqtt = _setup()
    wifi.set_default("home", "pw")
    sta = network.WLAN.instances[0]
    sta.link_up = False
    wifi._last_try = 0
    import time
    wifi._last_try = time.ticks_add(time.ticks_ms(), -6000)
    wifi.ensure_default()
    assert sta.connect_calls == [("home", "pw")]
    wifi.connect("own", "x")
    wifi.disconnect()
    sta.link_up = False
    wifi._last_try = time.ticks_add(time.ticks_ms(), -6000)
    wifi.poll()
    assert sta.connect_calls[-1] == ("home", "pw")
