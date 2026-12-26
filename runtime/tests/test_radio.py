# test_radio.py - Radio blocks (runtime/espbits/radio.py): packet codec, group filter, handlers, properties and
# the lazy radio start, on a fake ESP-NOW air.
import struct
import support
import fake_espnow

MAC_A = bytes.fromhex("020000000001")
MAC_B = bytes.fromhex("020000000002")


def _rig():
    """Fresh runtime: this board (A) runs radio.py, a second chip (B) is driven by hand through its Core."""
    support.fresh()
    from espbits import _enowcore, radio, _sched
    air = fake_espnow.Air()
    ra, rb = air.add(MAC_A, channel=1), air.add(MAC_B, channel=1)
    _enowcore._core = _enowcore.Core(ra)
    other = _enowcore.Core(rb)
    other.ensure(1)
    return radio, _enowcore, _sched, air, other


def _drain(other):
    """Packets the other chip received: [(mac, packet)]."""
    other.poll()
    return [(m, p) for m, p, _ in other.take(0xE6)]


def _deliver(radio, other, ptype, group, body, serial=77):
    """The other chip broadcasts one packet."""
    other.send(fake_espnow.BROADCAST, radio.encode(ptype, group, serial, body, now=1234))


def test_codec_roundtrip_for_the_three_types():
    radio, *_ = _rig()
    n = radio.decode(radio.encode(1, 5, 9, struct.pack("<d", 2.5), now=10))
    assert n == (1, 5, 9, 10, (2.5,))
    s = radio.decode(radio.encode(2, 0, 0, "grüß".encode(), now=0))
    assert s[4] == ("grüß",)
    v = radio.decode(radio.encode(3, 0, 0, bytes((3,)) + b"tmp" + struct.pack("<d", -4.0), now=0))
    assert v[4] == ("tmp", -4.0)


def test_bad_packets_are_ignored():
    radio, *_ = _rig()
    assert radio.decode(b"") is None
    assert radio.decode(b"\xe5" + bytes(20)) is None                    # an upload packet
    assert radio.decode(radio.encode(1, 0, 0, b"\x00" * 3)) is None     # number needs 8 bytes
    assert radio.decode(radio.encode(3, 0, 0, bytes((200,)) + b"x" * 9)) is None
    assert radio.decode(radio.encode(2, 0, 0, b"\xff\xfe")) is None      # not UTF-8
    assert radio.decode(radio.encode(2, 0, 0, b"x" * 201)) is None
    assert radio.decode(radio.encode(9, 0, 0, b"")) is None


def test_sending_broadcasts_number_string_and_value_with_group_and_serial():
    radio, core, sched, air, other = _rig()
    radio.set_group(7)
    radio.set_transmit_serial_number(True)
    radio.send_number(42)
    radio.send_string("hello")
    radio.send_value("a-very-long-name-over-16", 3.5)
    got = [radio.decode(p) for _m, p in _drain(other)]
    assert [g[0] for g in got] == [1, 2, 3] and all(g[1] == 7 for g in got)
    assert got[0][4] == (42.0,) and got[1][4] == ("hello",) and got[2][4] == ("a-very-long-name", 3.5)
    assert got[0][2] == int.from_bytes(MAC_A[-4:], "big")
    radio.set_transmit_serial_number(False)
    radio.send_number(1)
    assert radio.decode(_drain(other)[0][1])[2] == 0


def test_long_string_is_cut_to_200_bytes_and_fits_the_air():
    radio, core, sched, air, other = _rig()
    radio.send_string("x" * 500)
    (m, p), = _drain(other)
    assert len(radio.decode(p)[4][0]) == 200 and len(p) <= 250


def test_received_packets_reach_handlers_of_the_group_only_and_set_properties():
    radio, core, sched, air, other = _rig()
    seen = []
    radio.set_group(3)
    radio.on_received_number(lambda n: seen.append(("n", n)))
    radio.on_received_string(lambda s: seen.append(("s", s)))
    radio.on_received_value(lambda name, v: seen.append(("v", name, v)))
    _deliver(radio, other, 1, 4, struct.pack("<d", 99.0))                 # another group: dropped
    _deliver(radio, other, 1, 3, struct.pack("<d", 5.0))
    _deliver(radio, other, 2, 3, b"hi")
    _deliver(radio, other, 3, 3, bytes((1,)) + b"k" + struct.pack("<d", 1.5))
    radio.poll()
    assert support.wait_for(lambda: len(seen) == 3)
    assert sorted(seen) == [("n", 5.0), ("s", "hi"), ("v", "k", 1.5)]
    assert radio.received_packet(0) == -50 and radio.received_packet(1) == 77 and radio.received_packet(2) == 1234
    assert radio.received_packet(9) == 0
    sched.request_stop()


def test_the_radio_is_not_started_by_programs_that_never_use_it():
    radio, core, sched, air, other = _rig()
    assert not core.get().ready
    radio.send_number(1)
    assert core.get().ready


def test_channel_power_and_clamping():
    radio, core, sched, air, other = _rig()
    radio.set_channel(99)
    assert core.get().channel() == 13
    radio.set_group(-4)
    assert radio._group == 0
    radio.set_transmit_power(7)
    assert air.radios[0].sta.config_calls[-1] == {"txpower": 20}
    air.radios[0].sta.connected = True
    radio.set_channel(5)                                                  # follows the access point: ignored
    assert core.get().channel() == 13


def test_a_missing_radio_is_reported_once_and_does_not_raise():
    support.fresh()
    from espbits import _enowcore, radio
    _enowcore._core = _enowcore.Core()                                    # a real SystemRadio: no `espnow` module here
    radio.send_number(1)
    radio.send_string("x")
    assert radio._warned
