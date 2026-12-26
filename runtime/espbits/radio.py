# radio.py - Radio blocks (micro:bit style) on ESP-NOW broadcast: numbers, strings and name/value pairs between boards.
#
# Packet (inside one ESP-NOW broadcast, at most 250 bytes):
#   0xE6 | type u8 | group u8 | serial u32 | time_ms u32 | body          (little endian, 11 byte header)
#   type 1 number: f64            type 2 string: UTF-8 (<= 200 bytes)      type 3 value: name length u8, name (<= 16), f64
# Like the micro:bit radio it is unauthenticated, unencrypted and unacknowledged: not a security feature. The group
# is filtered in software (ESP-NOW has no groups). The ESP-NOW driver is started on the first radio call
# (_enowcore), so programs without Radio blocks pay no RAM. Received packets are queued per handler (at most 8) by the
# pump hook poll() and delivered by the handler's worker task, the same pattern as mqtt.py.

import struct
import time
from espbits import _enowcore, _sched, _trace

TYPE_NUMBER, TYPE_STRING, TYPE_VALUE = 1, 2, 3
HEADER = 11
MAX_STRING = 200
MAX_NAME = 16
QUEUE_MAX = 8
POLL_MS = 10

_group = 0
_channel = 1
_power = None
_send_serial = False
_subs = []                      # _Sub objects
_last = (0, 0, 0)               # signal strength (dBm), serial number, time of the last received packet
_last_poll = 0
_warned = False


class _Sub:
    """One on-received registration: packet type, queue and handler."""

    def __init__(self, ptype, handler, index):
        self.ptype = ptype
        self.handler = handler
        self.queue = []
        self.key = ("radio", index)

    def run(self):
        """Handler task body: delivers all queued packets in order."""
        while self.queue:
            args = self.queue.pop(0)
            self.handler(*args)


def encode(ptype, group, serial, body, now=None):
    """Builds a packet."""
    t = (time.ticks_ms() if now is None else now) & 0xFFFFFFFF
    return struct.pack("<BBBII", _enowcore.MAGIC_RADIO, ptype, group, serial & 0xFFFFFFFF, t) + body


def decode(packet):
    """Parses a packet into (type, group, serial, time, args) with args = the values the handler receives, or None."""
    if len(packet) < HEADER or packet[0] != _enowcore.MAGIC_RADIO:
        return None
    _m, ptype, group, serial, t = struct.unpack("<BBBII", packet[:HEADER])
    body = packet[HEADER:]
    try:
        if ptype == TYPE_NUMBER and len(body) == 8:
            return ptype, group, serial, t, (struct.unpack("<d", body)[0],)
        if ptype == TYPE_STRING and len(body) <= MAX_STRING:
            return ptype, group, serial, t, (bytes(body).decode(),)
        if ptype == TYPE_VALUE and len(body) >= 9 and body[0] <= MAX_NAME and len(body) == 1 + body[0] + 8:
            n = body[0]
            return ptype, group, serial, t, (bytes(body[1:1 + n]).decode(), struct.unpack("<d", body[1 + n:])[0])
    except (ValueError, UnicodeError):
        pass
    return None


def _core():
    """The ESP-NOW owner, started on first use on the radio channel."""
    core = _enowcore.get()
    core.ensure(_channel)
    return core


def _serial():
    """Serial number sent with packets: the last 4 bytes of the MAC when enabled, else 0."""
    if not _send_serial:
        return 0
    return int.from_bytes(_core().mac()[-4:], "big")


def _transmit(ptype, body):
    """Broadcasts one packet; failures are silent (the micro:bit radio does not report them either), a missing radio is reported once."""
    global _warned
    try:
        _core().send(_enowcore.BROADCAST, encode(ptype, _group, _serial(), body))
    except (OSError, ImportError, MemoryError) as e:
        if not _warned:
            _warned = True
            print("espbits: radio not available:", e)


def set_group(group):
    """Sets the group (0..255); only packets of the same group are delivered."""
    global _group
    _group = max(0, min(255, int(group)))
    _trace.rec("radio.set_group", _group)


def set_channel(channel):
    """Sets the WiFi channel (1..13). Ignored while the board is connected to a WiFi network: the channel follows the access point."""
    global _channel
    _channel = max(1, min(13, int(channel)))
    _trace.rec("radio.set_channel", _channel)
    try:
        if not _core().set_channel(_channel):
            print("espbits: radio channel follows the WiFi network while it is connected")
    except (OSError, ImportError, MemoryError):
        pass                                           # applied at the first send / receive


def set_transmit_power(power):
    """Sets the transmit power 0..7 (maps to 2..20 dBm)."""
    global _power
    _power = max(0, min(7, int(power)))
    _trace.rec("radio.set_transmit_power", _power)
    try:
        _core().set_power(2 + _power * 18 // 7)
    except (OSError, ImportError, MemoryError):
        pass


def set_transmit_serial_number(transmit):
    """Includes (or hides) this board's serial number in sent packets."""
    global _send_serial
    _send_serial = bool(transmit)
    _trace.rec("radio.set_transmit_serial_number", 1 if _send_serial else 0)


def send_number(value):
    """Broadcasts a number."""
    _trace.rec("radio.send_number", value)
    _transmit(TYPE_NUMBER, struct.pack("<d", value))


def send_string(text):
    """Broadcasts a text (cut to 200 bytes)."""
    _trace.rec("radio.send_string", text)
    _transmit(TYPE_STRING, text.encode()[:MAX_STRING])


def send_value(name, value):
    """Broadcasts a name / number pair (name cut to 16 bytes)."""
    _trace.rec("radio.send_value", name, value)
    n = name.encode()[:MAX_NAME]
    _transmit(TYPE_VALUE, bytes((len(n),)) + n + struct.pack("<d", value))


def _register(ptype, handler):
    try:
        _core()                                        # listening needs the radio on from now on
    except (OSError, ImportError, MemoryError) as e:
        print("espbits: radio not available:", e)
    sub = _Sub(ptype, handler, len(_subs))
    _sched.on(sub.key, sub.run)
    _subs.append(sub)
    _sched.add_poller(poll)
    _sched.add_cleanup(_cleanup)


def on_received_number(handler):
    """Calls handler(number) for every received number of the group."""
    _register(TYPE_NUMBER, handler)


def on_received_string(handler):
    """Calls handler(text) for every received string of the group."""
    _register(TYPE_STRING, handler)


def on_received_value(handler):
    """Calls handler(name, value) for every received name / value pair of the group."""
    _register(TYPE_VALUE, handler)


def received_packet(prop):
    """Property of the last received packet: 0 signal strength (dBm), 1 serial number, 2 time of sending (ms)."""
    return _last[prop] if 0 <= prop < 3 else 0


def poll():
    """Pump hook: queues the received packets of our group for the handlers."""
    global _last_poll, _last
    now = time.ticks_ms()
    if time.ticks_diff(now, _last_poll) < POLL_MS or not _subs:
        return
    _last_poll = now
    try:
        core = _core()
        core.poll()
        packets = core.take(_enowcore.MAGIC_RADIO)
    except (OSError, ImportError, MemoryError):
        return
    for _mac, packet, rssi in packets:
        parsed = decode(packet)
        if parsed is None or parsed[1] != _group:
            continue
        ptype, _g, serial, t, args = parsed
        _last = (rssi if rssi is not None else 0, serial, t)
        for s in _subs:
            if s.ptype == ptype:
                if len(s.queue) < QUEUE_MAX:
                    s.queue.append(args)
                _sched.fire(s.key)


def _cleanup():
    """Program stop: forgets the handlers (the radio itself stays up for the upload transport)."""
    del _subs[:]
