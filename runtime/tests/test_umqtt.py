# test_umqtt.py - MQTT 3.1.1 packets of the own client against a fake transport.
import support


class FakeTransport:
    """Records sent bytes and serves scripted incoming bytes (readable while bytes remain)."""

    def __init__(self):
        self.sent = []
        self.incoming = b""
        self.closed = False

    def send(self, data):
        self.sent.append(bytes(data))

    def recv(self, n):
        out, self.incoming = self.incoming[:n], self.incoming[n:]
        return out

    def readable(self):
        return len(self.incoming) > 0

    def close(self):
        self.closed = True


def _client(**kw):
    support.fresh()
    from espbits import _umqtt
    t = FakeTransport()
    t.incoming = b"\x20\x02\x00\x00"          # CONNACK, session not present, accepted
    c = _umqtt.Client("cid", "host", 1883, kw.get("keepalive", 60), lambda h, p: t)
    return _umqtt, c, t



def test_connect_packet_with_clean_session():
    _umqtt, c, t = _client()
    c.connect()
    # 0x10, len 15, "MQTT", level 4, flags 0x02, keepalive 60, client id "cid"
    assert t.sent[0] == b"\x10\x0f\x00\x04MQTT\x04\x02\x00\x3c\x00\x03cid"


def test_connect_with_last_will():
    _umqtt, c, t = _client()
    c.set_last_will("a/b", "bye")
    c.connect()
    pkt = t.sent[0]
    assert pkt[9] == 0x06                               # clean session + will flag
    assert pkt.endswith(b"\x00\x03cid\x00\x03a/b\x00\x03bye")


def test_refused_connection_raises():
    _umqtt, c, t = _client()
    t.incoming = b"\x20\x02\x00\x05"                    # not authorised
    assert "refused" in support.raises(_umqtt.MQTTException, c.connect)


def test_publish_and_subscribe_packets():
    _umqtt, c, t = _client()
    c.connect()
    c.publish("t/x", "hello")
    assert t.sent[-1] == b"\x30\x0a\x00\x03t/xhello"
    c.subscribe("t/#")
    assert t.sent[-1] == b"\x82\x08\x00\x01\x00\x03t/#\x00"


def test_incoming_publish_reaches_the_callback():
    _umqtt, c, t = _client()
    c.connect()
    got = []
    c.callback = lambda topic, payload: got.append((topic, payload))
    t.incoming = b"\x30\x0a\x00\x03t/xhello" + b"\x90\x03\x00\x01\x00"      # PUBLISH + SUBACK
    assert c.check_msg() and c.check_msg()
    assert got == [("t/x", b"hello")]
    assert not c.check_msg()                                                  # nothing waiting


def test_qos1_publish_is_acknowledged():
    _umqtt, c, t = _client()
    c.connect()
    c.callback = lambda topic, payload: None
    t.incoming = b"\x32\x0c\x00\x03t/x\x00\x07hello"
    c.check_msg()
    assert t.sent[-1] == b"\x40\x02\x00\x07"


def test_long_remaining_length_is_encoded():
    support.fresh()
    from espbits import _umqtt
    assert _umqtt._varint(0) == b"\x00"
    assert _umqtt._varint(127) == b"\x7f"
    assert _umqtt._varint(128) == b"\x80\x01"
    assert _umqtt._varint(16384) == b"\x80\x80\x01"


def test_ping_is_sent_when_idle_and_dead_broker_is_detected():
    _umqtt, c, t = _client(keepalive=1)
    c.connect()
    import time
    time.sleep_ms(600)
    c.tick()
    assert t.sent[-1] == b"\xc0\x00"
    time.sleep_ms(1000)
    assert "does not answer" in support.raises(OSError, c.tick)


def test_closed_connection_raises_oserror():
    _umqtt, c, t = _client()
    c.connect()
    t.readable = lambda: True            # data is "waiting" but the peer closed: recv returns b""
    assert "closed" in support.raises(OSError, c.check_msg)


def test_disconnect_sends_goodbye_and_closes():
    _umqtt, c, t = _client()
    c.connect()
    c.disconnect()
    assert t.sent[-1] == b"\xe0\x00" and t.closed


def test_connect_with_retained_will_user_and_password():
    support.fresh()
    from espbits import _umqtt
    t = FakeTransport()
    t.incoming = b"\x20\x02\x00\x00"
    c = _umqtt.Client("cid", "host", 1883, 60, lambda h, p: t, user="u", password="pw")
    c.set_last_will("a/b", "bye", True)
    c.connect()
    pkt = t.sent[0]
    assert pkt[9] == 0x02 | 0x04 | 0x20 | 0x80 | 0x40                    # clean, will, will retain, user, password
    assert pkt.endswith(b"\x00\x03cid\x00\x03a/b\x00\x03bye\x00\x01u\x00\x02pw")


def test_retained_publish_sets_the_retain_bit_and_max_message_is_per_client():
    _umqtt, c, t = _client()
    c.connect()
    c.publish("a", b"x", True)
    assert t.sent[-1][0] == 0x31
    c.publish("a", b"x")
    assert t.sent[-1][0] == 0x30
    c.max_message = 4
    got = []
    c.callback = lambda topic, data: got.append(data)
    t.incoming = b"\x30\x09\x00\x01a" + b"123456" + b"\x30\x04\x00\x01a1"
    assert c.check_msg() and c.check_msg()
    assert got == [b"1"]                                               # the 6 byte message was skipped


def test_refused_suback_is_remembered():
    _umqtt, c, t = _client()
    c.connect()
    c.subscribe("a/b")
    t.incoming = b"\x90\x03\x00\x01\x00"
    c.check_msg()
    assert c.sub_refused is False
    c.subscribe("a/c")
    t.incoming = b"\x90\x03\x00\x02\x80"
    c.check_msg()
    assert c.sub_refused is True
