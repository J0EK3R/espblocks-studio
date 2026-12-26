# _ble.py - Bluetooth LE transport plugin of the wireless upload: advertising and the GATT service.
#
# Off by default. The editor enables it over USB by writing /ble.json:
#   {"enabled": true, "board": "iotbit", "salt": "<hex>", "pin_hash": "<hex sha256(salt + pin)>"}
# _xport.start_all() (called by boot.run) creates the transport through create(); every failure is swallowed
# there, a broken radio must never stop the user program. The protocol itself lives in _bleproto.py
# (docs/ble-protocol.md); the shared hooks, the Session and the console sink come from _xport.py.
#
# Uses the built-in low-level `bluetooth` module (no aioble, no asyncio). The ESP32 port runs the
# IRQ handler through the scheduler (not as a hard IRQ), so allocating memory, writing flash and
# calling _sched.stop() inside the handler is allowed.

import gc
import time

from espbits import _xport

SERVICE_UUID = "e5b10000-5b1e-4b6b-9a52-6573706c6f61"
RX_UUID = "e5b10001-5b1e-4b6b-9a52-6573706c6f61"
TX_UUID = "e5b10002-5b1e-4b6b-9a52-6573706c6f61"
NAME_PREFIX = "ESPBlocks-"
ADV_INTERVAL_US = 100000
PREFERRED_MTU = 247
RX_BUFFER = 512

# event numbers of bluetooth.BLE.irq()
_IRQ_CENTRAL_CONNECT = 1
_IRQ_CENTRAL_DISCONNECT = 2
_IRQ_GATTS_WRITE = 3
_IRQ_MTU_EXCHANGED = 21

# indirection the tests replace (attributes of built-in modules cannot be assigned on the MicroPython unix port)
_sleep_ms = time.sleep_ms


def adv_payload(name):
    """Advertising data: flags + complete local name."""
    n = name.encode()
    return b"\x02\x01\x06" + bytes([len(n) + 1, 0x09]) + n


def scan_response(uuid_bytes):
    """Scan response: the 128-bit service UUID (little endian, as sent over the air)."""
    return bytes([17, 0x07]) + uuid_bytes


def uuid_le_bytes(text):
    """Bytes of a UUID string in the little-endian order used in advertising data."""
    raw = bytes(int(text.replace("-", "")[i:i + 2], 16) for i in range(0, 32, 2))
    return bytes(reversed(raw))


class BleService(_xport.Transport):
    """GATT server + advertising for one board (a Transport plugin)."""

    name = "ble"

    def __init__(self, bt, cfg):
        self.bt = bt
        self.ble = bt.BLE()
        self.conn = None
        self.rx = self.tx = None
        self.host = None
        self.session = None
        self.ble_name = NAME_PREFIX + "0000"
        self.pin_key = bytes(int(cfg["pin_hash"][i:i + 2], 16) for i in range(0, len(cfg["pin_hash"]), 2))
        self.salt = cfg.get("salt", "")

    def start(self, host):
        """Switches the radio on, registers the service and starts advertising."""
        self.host = host
        self.session = host.session
        gc.collect()                      # a defragmented heap before NimBLE takes its share
        self.ble.active(True)
        try:
            self.ble.config(mtu=PREFERRED_MTU)
        except (OSError, ValueError):
            pass                          # older builds: the default MTU stays (slower, works)
        self.ble.irq(self._irq)
        flags_w, flags_n = 0x08, 0x10     # write, notify
        ((self.rx, self.tx),) = self.ble.gatts_register_services((
            (self.bt.UUID(SERVICE_UUID), ((self.bt.UUID(RX_UUID), flags_w), (self.bt.UUID(TX_UUID), flags_n))),))
        self.ble.gatts_set_buffer(self.rx, RX_BUFFER, True)     # append mode: writes are concatenated, none is lost
        mac = self.ble.config("mac")
        mac = mac[1] if isinstance(mac, tuple) else mac
        self.ble_name = NAME_PREFIX + "%02X%02X" % (mac[-2], mac[-1])
        self.ble.config(gap_name=self.ble_name)
        self._advertise()

    def _advertise(self):
        """(Re)starts connectable advertising."""
        self.ble.gap_advertise(ADV_INTERVAL_US, adv_data=adv_payload(self.ble_name),
                               resp_data=scan_response(uuid_le_bytes(SERVICE_UUID)))

    def _irq(self, event, data):
        """BLE event handler (runs in the scheduler, see the header)."""
        if event == _IRQ_CENTRAL_CONNECT:
            self.conn = data[0]
            self.session.connect()
        elif event == _IRQ_CENTRAL_DISCONNECT:
            self.conn = None
            self.session.disconnect()
            self._advertise()
        elif event == _IRQ_MTU_EXCHANGED:
            self.session.set_mtu(data[1])
        elif event == _IRQ_GATTS_WRITE and data[1] == self.rx:
            self.session.feed(self.ble.gatts_read(self.rx))

    @property
    def max_frame(self):
        """Bytes per notification / write: ATT MTU - 3 of the current link (20 before the session exists)."""
        return self.session.max_frame if self.session else 20

    def connected(self):
        """True while an authenticated client is connected."""
        return self.conn is not None and self.session.authed

    def send_stream(self, data):
        """Sends bytes to the client in pieces of at most MTU - 3 bytes."""
        if self.conn is None:
            return False
        step = self.session.max_frame
        for i in range(0, len(data), step):
            if not self._notify_piece(data[i:i + step]):
                return False
        return True

    def _notify_piece(self, piece):
        """One notification; retries briefly when the stack's buffers are full."""
        for _ in range(20):
            try:
                self.ble.gatts_notify(self.conn, self.tx, piece)
                return True
            except OSError:
                _sleep_ms(10)
        return False

    def step(self, now):
        """Service round: program output goes to the client (the Session timeout is checked by the next frame / disconnect)."""
        self.session.poll()
        _xport.drain_console(self, self.host)


def create(cfg, root=""):
    """Transport factory: the BleService, or None when /ble.json has no PIN hash or the module is missing."""
    if not cfg.get("pin_hash"):
        return None
    try:
        import bluetooth
    except ImportError:
        return None
    return BleService(bluetooth, cfg)
