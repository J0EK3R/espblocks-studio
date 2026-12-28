# _enowcore.py - the single owner of the ESP-NOW radio (shared by the upload transport _enow.py, the radio stick
# _bridge.py and the Radio blocks radio.py).
#
# One chip has one ESP-NOW interface, so exactly one object talks to it: `Core`. It starts the station interface (no
# association, so the channel is ours), adds peers on demand, sends, and sorts every received packet by its first byte
# into bounded queues: 0xE5 = upload protocol (probe / beacon / secure message), 0xE6 = Radio blocks. Users take their
# packets with take(magic); nothing here blocks and nothing here runs user code (RX only queues).
# The radio object is injectable (`radio.sta`, `radio.esp`) so the tests run two chips on a fake air.

import gc

MAGIC_UPLOAD = 0xE5
MAGIC_RADIO = 0xE6
BROADCAST = b"\xff" * 6
WIFI_MIN_FREE = 30000        # bytes of free heap the WiFi driver needs on top (docs/decisions.md D6); below: do not start
QUEUE_MAX = 16               # received packets remembered per magic byte
MAX_PACKET = 250             # ESP-NOW payload limit; a longer "packet" is a firmware artefact (see poll)
DEFAULT_CHANNEL = 1

_core = None                 # the singleton (tests replace it)
_mem_free = gc.mem_free      # indirection the tests replace (built-in module attributes are read-only on the unix port)


class SystemRadio:
    """The real chip: network.WLAN(STA_IF) and espnow.ESPNow()."""

    def __init__(self):
        import network
        import espnow
        self.sta = network.WLAN(network.STA_IF)
        self.esp = espnow.ESPNow()


class Core:
    """Owner of the ESP-NOW interface."""

    def __init__(self, radio=None):
        self._radio = radio
        self.ready = False
        self._peers = set()
        self._queues = {}
        self._ch = 0                 # last valid channel read back (see channel())

    # ---- lifecycle ----
    def ensure(self, channel=None):
        """Starts the interface once (lazily: programs without radio use never pay the WiFi driver RAM)."""
        if self.ready:
            if channel is not None:
                self.set_channel(channel)
            return
        gc.collect()
        if _mem_free() < WIFI_MIN_FREE:
            raise MemoryError("not enough free memory for ESP-NOW (%d bytes)" % _mem_free())
        if self._radio is None:
            self._radio = SystemRadio()
        sta, esp = self._radio.sta, self._radio.esp
        sta.active(True)
        try:
            sta.config(pm=sta.PM_NONE)             # power saving would make the receiver deaf
        except (OSError, ValueError, AttributeError):
            pass
        self.set_channel(channel if channel is not None else DEFAULT_CHANNEL)
        esp.active(True)
        try:
            esp.irq(lambda e: self.poll())         # queue packets as they arrive (the Radio blocks have no service thread)
        except (AttributeError, OSError):
            pass
        self.ready = True

    def mac(self):
        """Station MAC (6 bytes)."""
        return bytes(self._radio.sta.config("mac"))

    def bid(self):
        """Board id = 12 lower case hex digits of the station MAC."""
        return "".join("%02x" % b for b in self.mac())

    # ---- channel ----
    def channel(self):
        """The channel the interface is on (the access point's channel while connected to WiFi).

        A beacon body in a bench replay once showed channel 142 (the tag was not checked there; the editor verifies it now
        before it uses the value). Whether the board read a bad value is not proven; a value outside 1..14 is replaced by the
        last sane one anyway."""
        ch = self._radio.sta.config("channel")
        if 1 <= ch <= 14:
            self._ch = ch                          # remember the last sane reading
        return self._ch if self._ch else ch

    def set_channel(self, ch):
        """Moves to channel `ch`; ignored while the station is connected to an access point (the channel follows it)."""
        sta = self._radio.sta
        if sta.isconnected():
            return False
        try:
            sta.config(channel=ch)
        except (OSError, ValueError):
            return False
        return True

    def set_power(self, dbm):
        """Sets the transmit power in dBm where the port supports it (silently ignored otherwise)."""
        try:
            self._radio.sta.config(txpower=dbm)
        except (OSError, ValueError):
            pass

    # ---- send / receive ----
    def _peer(self, mac):
        """Adds the peer once (unicast and broadcast both need one)."""
        if mac in self._peers:
            return
        try:
            self._radio.esp.add_peer(mac)
        except OSError:
            pass                                   # exists already, or the table is full (send reports the failure)
        self._peers.add(mac)

    def forget(self, mac):
        """Removes a peer (a finished session; the table holds only 20)."""
        if mac in self._peers and mac != BROADCAST:
            try:
                self._radio.esp.del_peer(mac)
            except OSError:
                pass
            self._peers.discard(mac)

    def send(self, mac, data):
        """Sends one packet (<= 250 bytes). Returns True when the destination acknowledged it (broadcast: when sent)."""
        self._peer(mac)
        try:
            return bool(self._radio.esp.send(mac, data))
        except OSError:
            return False

    def rssi(self, mac):
        """Signal strength of the last packet from mac in dBm, or None."""
        try:
            return self._radio.esp.peers_table[mac][0]
        except (KeyError, AttributeError, TypeError):
            return None

    def poll(self, wait_ms=0):
        """Moves every received packet into the queue of its magic byte (oldest dropped when full).

        `wait_ms` lets the first read wait for a packet. Measured on the ESP32-S2 (MicroPython v1.29.0, 300 requests
        through the radio stick): reading with recv(0) returned about 7 % of the packets as a 1468 byte buffer (the real
        packet followed by zeros), so the message tag did not verify and the request was lost; with a short wait the
        loss fell to about 2 %. The padding is cut off here for the packets that still arrive that way.

        Called from the service thread, the main thread (radio.poll) and the stick loop. The list operations are not atomic
        in theory; with the interpreter lock a lost or duplicated packet is the worst case, which the protocols repair (upload
        frames are resent) or tolerate (radio packets are best effort)."""
        if not self.ready:
            return
        esp = self._radio.esp
        wait = wait_ms
        while True:
            mac, msg = esp.recv(wait)
            wait = 0                               # only the first read may wait: the rest is already queued
            if mac is None:
                return
            if len(msg) > MAX_PACKET:
                msg = bytes(msg).rstrip(b"\x00")
            if len(msg) < 2:
                continue
            q = self._queues.setdefault(msg[0], [])
            if len(q) >= QUEUE_MAX:
                del q[0]
            q.append((bytes(mac), bytes(msg), self.rssi(bytes(mac))))

    def take(self, magic):
        """Removes and returns the queued packets of one kind as [(mac, packet, rssi)]."""
        q = self._queues.get(magic)
        if not q:
            return []
        self._queues[magic] = []
        return q


def get():
    """The process wide Core."""
    global _core
    if _core is None:
        _core = Core()
    return _core
