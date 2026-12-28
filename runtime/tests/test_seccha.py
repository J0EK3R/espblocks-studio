# test_seccha.py - the board end of the secure channel: golden vectors, handshake, replay, tampering, BUSY, takeover.
import json
import support

VEC = json.load(open("test/vectors/secure-vectors.json"))
MASTER = bytes.fromhex(VEC["pbkdf2"]["master"])
BID = VEC["bid"]
CN = bytes.fromhex(VEC["cn"])
BN = bytes.fromhex(VEC["bn"])


def _rig(now=None):
    """A BoardChannel with a controllable clock, fixed board nonce and recording callbacks."""
    support.fresh()
    from espbits import _seccha
    clock = [1000] if now is None else now
    sent, got, events = [], [], []
    ch = _seccha.BoardChannel(MASTER, BID, sent.append, clock=lambda: clock[0], urandom=lambda n: BN[:n])
    ch.on_stream = got.append
    ch.on_open = lambda: events.append("open")
    ch.on_close = lambda: events.append("close")
    return _seccha, ch, clock, sent, got, events


def _host_keys(_seccha, cn=CN, bn=BN):
    return _seccha.derive(MASTER, BID, cn, bn)


def _hello(_seccha, ch, cn=CN):
    """Runs the handshake; returns the HS2 reply bytes."""
    replies = []
    ch.receive(_seccha.build_hs1(MASTER, BID, cn), replies.append)
    return replies


def test_golden_vectors_keys_handshake_and_data():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    for name in ("enc_h2b", "mac_h2b", "enc_b2h", "mac_b2h"):
        assert k[name].hex() == VEC["keys"][name], name
    assert _seccha.hs_key(MASTER).hex() == VEC["kHs"]
    assert _seccha.build_hs1(MASTER, BID, CN).hex() == VEC["hs1"]
    assert _hello(_seccha, ch) == [bytes.fromhex(VEC["hs2"])]
    for case in VEC["data"]:
        enc, mac = ("enc_h2b", "mac_h2b") if case["dir"] == "h2b" else ("enc_b2h", "mac_b2h")
        env = _seccha.seal(k[enc], k[mac], _seccha.DATA, case["seq"], bytes.fromhex(case["plain"]))
        assert env.hex() == case["envelope"]
        assert _seccha.open_envelope(k[enc], k[mac], env)[2].hex() == case["plain"]
    assert _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.BYE, 3).hex() == VEC["bye"]
    assert _seccha.beacon_tag(MASTER, BID, bytes.fromhex(VEC["beacon"]["body"])).hex() == VEC["beacon"]["tag"]


def test_session_opens_with_first_valid_data_and_delivers_the_stream():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    assert events == [] and not ch.established
    ch.receive(bytes.fromhex(VEC["data"][0]["envelope"]), lambda m: None)
    assert events == ["open"] and ch.established and got == [bytes.fromhex("01000001")]
    assert ch.send_stream(b"reply")
    assert _seccha.open_envelope(k["enc_b2h"], k["mac_b2h"], sent[0]) == (_seccha.DATA, 1, b"reply")


def test_replay_reorder_and_tampering_are_dropped():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    e1 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"one")
    e2 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 2, b"two")
    ch.receive(e2, lambda m: None)
    ch.receive(e1, lambda m: None)                     # older than the last accepted: reordering counts as loss
    ch.receive(e2, lambda m: None)                     # replay
    bad = bytearray(e2)
    bad[10] ^= 1
    ch.receive(bytes(bad), lambda m: None)             # tampered
    e3 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 5, b"five")
    ch.receive(e3, lambda m: None)                     # a gap (loss) is fine
    assert got == [b"two", b"five"]


def test_wrong_key_and_wrong_board_get_no_answer():
    _seccha, ch, clock, sent, got, events = _rig()
    replies = []
    ch.receive(_seccha.build_hs1(bytes(32), BID, CN), replies.append)
    ch.receive(_seccha.build_hs1(MASTER, "ffffffffffff", CN), replies.append)
    assert replies == []


def test_recorded_session_cannot_be_replayed_into_a_new_one():
    _seccha, ch, clock, sent, got, events = _rig()
    _hello(_seccha, ch)
    old = bytes.fromhex(VEC["data"][1]["envelope"])
    ch.receive(old, lambda m: None)
    assert got == [bytes.fromhex(VEC["data"][1]["plain"])]
    ch.close()
    # new board nonce: the recorded DATA of the old session does not verify any more
    from espbits import _seccha as s2
    ch2 = s2.BoardChannel(MASTER, BID, sent.append, clock=lambda: 5000, urandom=lambda n: b"\x07" * n)
    ch2.on_stream = got.append
    n = len(got)
    ch2.receive(s2.build_hs1(MASTER, BID, CN), lambda m: None)
    ch2.receive(old, lambda m: None)
    assert len(got) == n and not ch2.established


def test_second_host_gets_busy_until_the_session_is_idle():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    ch.receive(_seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"x"), lambda m: None)
    cn2 = b"\x22" * 16
    r = _hello(_seccha, ch, cn2)
    assert len(r) == 1 and r[0][1] == _seccha.BUSY and r[0][6:22] == cn2
    clock[0] += _seccha.SESSION_IDLE_MS + 1
    r = _hello(_seccha, ch, cn2)
    assert r[0][1] == _seccha.HS2
    # the takeover only happens with the first DATA of the new session
    assert ch.established and events == ["open"]
    k2 = _seccha.derive(MASTER, BID, cn2, r[0][22:38])
    ch.receive(_seccha.seal(k2["enc_h2b"], k2["mac_h2b"], _seccha.DATA, 1, b"y"), lambda m: None)
    assert events == ["open", "close", "open"] and got[-1] == b"y"


def test_the_same_sender_replaces_its_own_session_at_once_others_get_busy():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    replies = []
    ch.receive(_seccha.build_hs1(MASTER, BID, CN), replies.append, b"stick-1")
    ch.receive(_seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"x"), lambda m: None, b"stick-1")
    cn2 = b"\x33" * 16
    other = []
    ch.receive(_seccha.build_hs1(MASTER, BID, cn2), other.append, b"stick-2")       # another sender: BUSY
    assert other[0][1] == _seccha.BUSY
    anon = []
    ch.receive(_seccha.build_hs1(MASTER, BID, cn2), anon.append)                    # sender unknown: BUSY as before
    assert anon[0][1] == _seccha.BUSY
    same = []
    ch.receive(_seccha.build_hs1(MASTER, BID, cn2), same.append, b"stick-1")        # same sender, no BYE before
    assert same[0][1] == _seccha.HS2
    k2 = _seccha.derive(MASTER, BID, cn2, same[0][22:38])
    ch.receive(_seccha.seal(k2["enc_h2b"], k2["mac_h2b"], _seccha.DATA, 1, b"y"), lambda m: None, b"stick-1")
    assert events == ["open", "close", "open"] and got[-1] == b"y"


def test_repeated_hs1_repeats_the_same_hs2():
    _seccha, ch, clock, sent, got, events = _rig()
    a = _hello(_seccha, ch)
    b = _hello(_seccha, ch)
    assert a == b


def test_bye_closes_and_idle_poll_closes():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    ch.receive(_seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"x"), lambda m: None)
    ch.receive(_seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.BYE, 2), lambda m: None)
    assert events == ["open", "close"] and not ch.established
    assert ch.send_stream(b"x") is False
    _hello(_seccha, ch, b"\x33" * 16)
    assert not ch.poll()


def test_flood_of_bad_messages_is_dropped_before_mac_work():
    _seccha, ch, clock, sent, got, events = _rig()
    for _ in range(_seccha.BAD_LIMIT + 5):
        ch.receive(bytes((1, 3, 0, 0, 0, 1)) + b"\x00" * 20, lambda m: None)
    replies = []
    ch.receive(_seccha.build_hs1(MASTER, BID, CN), replies.append)
    assert replies == []                                # even a valid HS1 is ignored during the flood
    clock[0] += _seccha.BAD_WINDOW_MS + 1
    ch.receive(_seccha.build_hs1(MASTER, BID, CN), replies.append)
    assert len(replies) == 1


def test_repeated_authentic_messages_do_not_trip_the_bad_message_guard():
    # the radio stick sends a message again when the ACK got lost: repeats are normal and must not silence the board
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    e1 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"one")
    for _ in range(_seccha.BAD_LIMIT * 3):
        ch.receive(e1, lambda m: None)
    e2 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 2, b"two")
    ch.receive(e2, lambda m: None)
    assert got == [b"one", b"two"]                      # delivered once each, and the board still listens


def test_a_flood_of_repeats_is_still_dropped():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    _hello(_seccha, ch)
    e1 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"one")
    for _ in range(_seccha.DUP_LIMIT + 5):
        ch.receive(e1, lambda m: None)
    e2 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 2, b"two")
    ch.receive(e2, lambda m: None)
    assert got == [b"one"]                              # silent until the minute is over
    clock[0] += _seccha.BAD_WINDOW_MS + 1
    ch.receive(e2, lambda m: None)
    assert got == [b"one", b"two"]
