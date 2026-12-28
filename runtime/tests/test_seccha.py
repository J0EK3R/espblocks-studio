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


# ---- repeated requests: the board sends the recorded answers again, it never runs a request twice ----

def _echo_rig():
    """A session whose protocol answers every request with 'ans:<request>' (and counts how often requests ran)."""
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    ran = []
    def on_stream(plain):
        ran.append(plain)
        ch.send_stream(b"ans:" + plain)
    ch.on_stream = on_stream
    _hello(_seccha, ch)
    def request(seq, plain):
        env = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, seq, plain)
        ch.receive(env, lambda m: None)
        return env
    return _seccha, ch, clock, sent, ran, request, k


def _answers(_seccha, k, sent):
    return [_seccha.open_envelope(k["enc_b2h"], k["mac_b2h"], m) for m in sent]


def test_a_repeated_request_gets_the_identical_answer_and_runs_once():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    env = request(1, b"one")
    assert len(sent) == 1
    first = sent[0]
    ch.receive(env, lambda m: None)                     # the host heard nothing and sends the identical message again
    assert ran == [b"one"]                              # not run again
    assert sent == [first, first]                       # the very same sealed bytes (same sequence number, no new nonce)


def test_a_lost_request_is_simply_run_when_the_repeat_arrives():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    request(1, b"one")
    env2 = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 2, b"two")      # request 2 never arrived ...
    ch.receive(env2, lambda m: None)                                                # ... the repeat is the first the board sees
    assert ran == [b"one", b"two"] and len(sent) == 2


def test_the_answer_cache_is_bounded_by_entries_and_evicted_requests_are_not_answered_again():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    envs = [request(i, b"r%d" % i) for i in range(1, 8)]
    assert len(ran) == 7
    sent.clear()
    ch.receive(envs[0], lambda m: None)                 # request 1 was evicted (only the last CACHE_ENTRIES are kept)
    assert sent == [] and len(ran) == 7
    ch.receive(envs[-1], lambda m: None)                # the newest is still there
    assert len(sent) == 1


def test_the_answer_cache_is_bounded_by_bytes():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    big = b"x" * 200
    for i in range(1, 12):
        request(i, big)
    slot = ch._est
    assert slot.cache_bytes <= _seccha.CACHE_BYTES and len(slot.cache) <= _seccha.CACHE_ENTRIES
    assert slot.cache_bytes == sum(len(a) for e in slot.cache for a in e[1])


def test_a_repeat_while_the_request_is_still_running_does_not_run_it_twice():
    _seccha, ch, clock, sent, got, events = _rig()
    k = _host_keys(_seccha)
    ran = []
    holder = {}
    def on_stream(plain):
        ran.append(plain)
        ch.receive(holder["env"], lambda m: None)       # the identical message arrives (another thread) while it is processed
        ch.receive(holder["next"], lambda m: None)      # and so does the next request
        ch.send_stream(b"ans")
    ch.on_stream = on_stream
    _hello(_seccha, ch)
    holder["env"] = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 1, b"one")
    holder["next"] = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, 2, b"two")
    ch.receive(holder["env"], lambda m: None)
    assert ran == [b"one"] and len(sent) == 1           # neither the repeat nor the next one ran inside the running request
    assert not ch._busy


def test_a_frame_replayed_from_an_old_session_gets_no_answer():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    old = request(1, b"one")
    ch.close()
    # a new session (other nonces) on the same board: the old session's frame does not verify, so nothing is sent
    cn2 = bytes(range(16, 32))
    replies = []
    ch.receive(_seccha.build_hs1(MASTER, BID, cn2), replies.append)
    k2 = _seccha.derive(MASTER, BID, cn2, BN)
    ch.on_stream = lambda plain: ch.send_stream(b"ans2")
    ch.receive(_seccha.seal(k2["enc_h2b"], k2["mac_h2b"], _seccha.DATA, 1, b"hi"), lambda m: None)
    sent.clear()
    ch.receive(old, lambda m: None)
    assert sent == [] and ran == [b"one"]


def test_a_repeat_is_answered_only_a_few_times():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    env = request(1, b"one")
    for _ in range(20):
        ch.receive(env, lambda m: None)
    assert len(sent) == 1 + _seccha.RESEND_MAX


def test_tampered_repeats_get_no_answer_and_count_as_bad():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    env = bytearray(request(1, b"one"))
    env[7] ^= 1
    ch.receive(bytes(env), lambda m: None)
    assert len(sent) == 1 and ch._bad == 1


def test_an_envelope_whose_tag_lost_a_trailing_zero_to_the_padding_cut_still_verifies():
    _seccha, ch, clock, sent, ran, request, k = _echo_rig()
    # find a request whose tag ends in a zero byte, then deliver it without that byte
    for seq in range(1, 2000):
        env = _seccha.seal(k["enc_h2b"], k["mac_h2b"], _seccha.DATA, seq, b"p")
        if env[-1] == 0:
            break
    ch.receive(env[:-1], lambda m: None)
    assert ran == [b"p"]
