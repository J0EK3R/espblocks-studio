# _enow.py - ESP-NOW transport plugin of the wireless upload (docs/espnow-upload.md, docs/espnow-bridge-protocol.md).
#
# The editor talks to the board through a "radio stick" (another board on USB, see _bridge.py). Over the air:
#   PROBE  (broadcast, from the stick)  -> every enabled board answers with a BEACON after 0-100 ms of random jitter
#   BEACON (unicast to the prober)      -> board type, name, runtime version, channel + an authentication tag
#   MSG    (unicast, both directions)   -> one secure channel envelope (_seccha.py) holding one protocol frame
# Packets are `0xE5 | kind | body` and at most 250 bytes. The board sends NOTHING unsolicited (no beacons without a
# PROBE: airtime, privacy, battery). Configuration /espnow.json (written over USB by the editor):
#   {"enabled": true, "board": "iotbit", "name": "Desk 3", "key": "<hex master key>", "rfchan": 1}

from espbits import _enowcore, _seccha, _xport

KIND_PROBE, KIND_BEACON, KIND_MSG = 1, 2, 3
MAX_FRAME = 200                          # whole protocol frame per message: 2 (magic, kind) + 22 (envelope) + 200 < 250
JITTER_MS = 100
BOARD_CODES = {"iotbit": 1, "matrixbit": 2, "webbitv2": 3, "foxbit": 4}

# indirection the tests replace
_urandom = __import__("os").urandom


def beacon_body(board, name, fw, channel):
    """Presence body: board code u8, name, runtime version, channel (strings are length prefixed, at most 255 bytes)."""
    n, f = name.encode()[:32], fw.encode()[:32]
    return bytes((BOARD_CODES.get(board, 0), len(n))) + n + bytes((len(f),)) + f + bytes((channel,))


class EspNowTransport(_xport.Transport):
    """Answers probes and runs the protocol session over secure channel messages."""

    name = "espnow"
    max_frame = MAX_FRAME
    trusted = True                       # the secure channel authenticates the host

    def __init__(self, cfg, core=None):
        self.core = core or _enowcore.get()
        self.master = bytes(int(cfg["key"][i:i + 2], 16) for i in range(0, 64, 2))
        self.board = cfg.get("board", "iotbit")
        self.cfg_name = cfg.get("name", "")
        self.rfchan = int(cfg.get("rfchan", 1))
        self.channel = None
        self.host = None
        self._peer = None                # MAC of the host of the established session
        self._cur = None                 # MAC of the message being handled
        self._beacons = []               # (due ms, mac) answers waiting for their jitter

    def start(self, host):
        """Starts the radio interface and the secure channel."""
        self.host = host
        self.core.ensure(self.rfchan)
        bid = self.core.bid()
        if not self.cfg_name:
            self.cfg_name = "ESPBlocks-" + bid[-4:].upper()
        ch = self.channel = _seccha.BoardChannel(self.master, bid, self._send_peer)
        ch.on_open = self._opened
        ch.on_close = self._closed
        ch.on_stream = host.session.feed

    def _opened(self):
        self._peer = self._cur
        self.host.session.connect()

    def _closed(self):
        self.host.session.disconnect()
        if self._peer is not None:
            self.core.forget(self._peer)
        self._peer = None

    def _send_peer(self, envelope):
        """Secure channel -> the host of the session."""
        if self._peer is not None:
            self.core.send(self._peer, bytes((_enowcore.MAGIC_UPLOAD, KIND_MSG)) + envelope)

    def connected(self):
        """True while a host session is established."""
        return self.channel is not None and self.channel.established

    def send_stream(self, data):
        """One protocol frame to the host (one message)."""
        return self.channel is not None and self.channel.send_stream(data)

    def step(self, now):
        """Service round: packets, delayed beacons, timeouts, console."""
        self.core.poll()
        for mac, pkt, _rssi in self.core.take(_enowcore.MAGIC_UPLOAD):
            if len(pkt) >= 6 and pkt[1] == KIND_PROBE:
                self._beacons.append((now + _urandom(1)[0] * JITTER_MS // 255, mac))
            elif len(pkt) > 2 and pkt[1] == KIND_MSG:
                self._cur = mac
                self.channel.receive(pkt[2:], lambda m, to=mac: self.core.send(to, bytes((_enowcore.MAGIC_UPLOAD, KIND_MSG)) + m))
        self._answer_probes(now)
        self.channel.poll()
        self.host.session.poll()
        _xport.drain_console(self, self.host)

    def _answer_probes(self, now):
        """Sends the beacons whose jitter has passed."""
        due = [b for b in self._beacons if _ticks_diff(now, b[0]) >= 0]
        if not due:
            return
        self._beacons = [b for b in self._beacons if b not in due]
        body = beacon_body(self.board, self.cfg_name, self.host.hooks.runtime_version(), self.core.channel())
        tag = _seccha.beacon_tag(self.master, self.channel.bid, body)
        packet = bytes((_enowcore.MAGIC_UPLOAD, KIND_BEACON)) + body + tag
        for _due, mac in due:
            self.core.send(mac, packet)


def _ticks_diff(a, b):
    """a - b (the clock of the Runner thread wraps like time.ticks_ms)."""
    return ((a - b + 0x20000000) & 0x3FFFFFFF) - 0x20000000


def create(cfg, root=""):
    """Transport factory: None when /espnow.json has no usable key."""
    key = cfg.get("key", "")
    if len(key) != 64:
        return None
    try:
        int(key, 16)
    except ValueError:
        return None
    return EspNowTransport(cfg)
