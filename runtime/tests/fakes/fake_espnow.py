# fake_espnow.py - a shared "air" with several fake ESP32 radios for the ESP-NOW tests.
#
# `Air` is the ether: it knows every `FakeRadio`, delivers packets between radios that sit on the same WiFi channel
# (unicast to one MAC, broadcast to all), enforces the 250 byte limit, acknowledges unicast frames the way the
# 802.11 MAC does (send() returns False when the destination is absent or on another channel) and lets a test
# inject faults through `air.filter(src, dst, data) -> list of payloads to deliver` (drop = [], duplicate = [d, d]).
# A `FakeRadio` has the two attributes the runtime's _enowcore.Core uses: `sta` (WLAN-like) and `esp` (ESPNow-like).

BROADCAST = b"\xff" * 6
MAX_LEN = 250


class Air:
    """The ether."""

    def __init__(self):
        self.radios = []
        self.filter = None
        self.log = []                 # (src mac, dst mac, bytes) of everything that was put on the air

    def add(self, mac, channel=1, rssi=-50):
        """Creates a radio with the given station MAC."""
        r = FakeRadio(self, bytes(mac), channel, rssi)
        self.radios.append(r)
        return r

    def transmit(self, src, dst, data):
        """Delivers data from the src radio; returns True when the destination acknowledged (always True for broadcast)."""
        self.log.append((src.mac, dst, bytes(data)))
        delivered = False
        for r in self.radios:
            if r is src or not r.esp._active or r.sta.channel != src.sta.channel:
                continue
            if dst != BROADCAST and dst != r.mac:
                continue
            payloads = [bytes(data)] if self.filter is None else self.filter(src.mac, r.mac, bytes(data))
            for p in payloads:
                r.esp._deliver(src.mac, p, src.rssi)
            delivered = True
        return delivered or dst == BROADCAST


class FakeSta:
    """network.WLAN(STA_IF) look-alike."""
    PM_NONE = 0

    def __init__(self, radio, channel):
        self.radio = radio
        self.channel = channel
        self.is_active = False
        self.connected = False
        self.config_calls = []

    def active(self, on=None):
        if on is None:
            return self.is_active
        self.is_active = on

    def isconnected(self):
        return self.connected

    def config(self, *args, **kwargs):
        if args:
            if args[0] == "mac":
                return self.radio.mac
            if args[0] == "channel":
                return self.channel
            raise ValueError(args[0])
        self.config_calls.append(kwargs)
        if "channel" in kwargs:
            if self.connected:
                raise OSError("channel follows the access point")
            self.channel = kwargs["channel"]


class FakeEsp:
    """espnow.ESPNow look-alike."""

    def __init__(self, radio):
        self.radio = radio
        self._active = False
        self.peers = {}
        self._rx = []
        self._irq = None
        self.peers_table = {}
        self.send_failures = 0        # the next N unicast sends return False

    def active(self, on=None):
        if on is None:
            return self._active
        self._active = on

    def irq(self, fn):
        self._irq = fn

    def add_peer(self, mac, lmk=None, channel=0, ifidx=0, encrypt=False):
        if bytes(mac) in self.peers:
            raise OSError("ESP_ERR_ESPNOW_EXIST")
        if len(self.peers) >= 20:
            raise OSError("ESP_ERR_ESPNOW_FULL")
        self.peers[bytes(mac)] = channel

    def del_peer(self, mac):
        self.peers.pop(bytes(mac), None)

    def send(self, mac, msg, sync=True):
        if len(msg) > MAX_LEN:
            raise ValueError("ESP_ERR_ESPNOW_ARG")
        if bytes(mac) not in self.peers:
            raise OSError("ESP_ERR_ESPNOW_NOT_FOUND")
        if bytes(mac) != BROADCAST and self.send_failures:
            self.send_failures -= 1
            return False
        return self.radio.air.transmit(self.radio, bytes(mac), msg)

    def recv(self, timeout_ms=0):
        if self._rx:
            return self._rx.pop(0)
        return None, None

    def any(self):
        return bool(self._rx)

    def _deliver(self, src, data, rssi):
        self._rx.append((src, data))
        self.peers_table[src] = [rssi, 0]
        if self._irq:
            self._irq(self)


class FakeRadio:
    """One chip: station interface + ESP-NOW."""

    def __init__(self, air, mac, channel, rssi):
        self.air = air
        self.mac = mac
        self.rssi = rssi
        self.sta = FakeSta(self, channel)
        self.esp = FakeEsp(self)
