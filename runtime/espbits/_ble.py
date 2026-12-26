# _ble.py - Bluetooth LE glue of the wireless upload: advertising, the GATT service, the console tee.
#
# Off by default. The editor enables it over USB by writing /ble.json:
#   {"enabled": true, "board": "iotbit", "salt": "<hex>", "pin_hash": "<hex sha256(salt + pin)>"}
# boot.run() calls start() first; every failure is swallowed there, a broken radio must never stop
# the user program. The protocol itself lives in _bleproto.py (docs/ble-protocol.md).
#
# Uses the built-in low-level `bluetooth` module (no aioble, no asyncio). The ESP32 port runs the
# IRQ handler through the scheduler (not as a hard IRQ), so allocating memory, writing flash and
# calling _sched.stop() inside the handler is allowed.

import gc
import io
import json
import os
import time
import machine

from espbits import _bleproto, _sched

CONFIG_PATH = "/ble.json"
SERVICE_UUID = "e5b10000-5b1e-4b6b-9a52-6573706c6f61"
RX_UUID = "e5b10001-5b1e-4b6b-9a52-6573706c6f61"
TX_UUID = "e5b10002-5b1e-4b6b-9a52-6573706c6f61"
NAME_PREFIX = "ESPBlocks-"
ADV_INTERVAL_US = 100000
PREFERRED_MTU = 247
RX_BUFFER = 512
CONSOLE_QUEUE = 512          # bytes of program output remembered while the link is busy

# event numbers of bluetooth.BLE.irq()
_IRQ_CENTRAL_CONNECT = 1
_IRQ_CENTRAL_DISCONNECT = 2
_IRQ_GATTS_WRITE = 3
_IRQ_MTU_EXCHANGED = 21

# indirections the tests replace (attributes of built-in modules cannot be assigned on the MicroPython unix port)
_sleep_ms = time.sleep_ms
_dupterm = getattr(os, "dupterm", None)

_service = None              # the running BleService (None = BLE off)


def load_config(root=""):
    """Returns the parsed /ble.json or None when missing, broken or disabled."""
    try:
        with open(root + CONFIG_PATH) as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(cfg, dict) or not cfg.get("enabled") or not cfg.get("pin_hash"):
        return None
    return cfg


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


class _Hooks:
    """What the protocol session may ask of the board."""

    def __init__(self, board, root):
        self.board = board
        self.root = root

    def stop_program(self):
        """BEGIN: stop the running program and switch its outputs off."""
        _sched.stop()

    def request_stop(self):
        """STOP: Ctrl-C equivalent."""
        _sched.request_stop()

    def reset(self):
        """FINISH: hard reset shortly after the reply left the radio."""
        _sleep_ms(300)
        machine.reset()

    def free_mem(self):
        """Free heap in bytes."""
        gc.collect()
        return gc.mem_free()

    def runtime_version(self):
        """Content of /lib/espbits/VERSION or an empty string."""
        try:
            with open(self.root + "/lib/espbits/VERSION") as f:
                return f.read().strip()
        except OSError:
            return ""

    def board_id(self):
        """Board table name from /ble.json."""
        return self.board


class _ConsoleTee(io.IOBase):
    """Stream for os.dupterm: copies everything the program prints to the authenticated BLE client."""

    def __init__(self, service):
        self.service = service

    def write(self, data):
        """Called by MicroPython with the bytes that go to the terminal."""
        self.service.console(bytes(data))
        return len(data)

    def readinto(self, buf):
        """No input over this channel (STOP is a protocol command)."""
        return None


class BleService:
    """GATT server + advertising + session for one board."""

    def __init__(self, bt, cfg, root=""):
        self.bt = bt
        self.ble = bt.BLE()
        self.conn = None
        self.rx = self.tx = None
        self.name = NAME_PREFIX + "0000"
        self._queue = bytearray()
        self._busy = False
        hooks = _Hooks(cfg.get("board", "iotbit"), root)
        self.session = _bleproto.Session(self._notify, _bleproto.OsFs(root), hooks,
                                         bytes(int(cfg["pin_hash"][i:i + 2], 16) for i in range(0, len(cfg["pin_hash"]), 2)),
                                         cfg.get("salt", ""))

    def begin(self):
        """Switches the radio on, registers the service and starts advertising."""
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
        self.name = NAME_PREFIX + "%02X%02X" % (mac[-2], mac[-1])
        self.ble.config(gap_name=self.name)
        self._advertise()
        if _dupterm:
            _dupterm(_ConsoleTee(self), 1)     # slot 1: the USB REPL on slot 0 keeps working

    def _advertise(self):
        """(Re)starts connectable advertising."""
        self.ble.gap_advertise(ADV_INTERVAL_US, adv_data=adv_payload(self.name),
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

    def _notify(self, data):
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

    def console(self, data):
        """Program output: queued (newest 512 bytes) and sent while a client is authenticated."""
        if self._busy or self.conn is None or not self.session.authed:
            return
        self._busy = True               # printing from inside the send path must not recurse
        try:
            self._queue += data
            if len(self._queue) > CONSOLE_QUEUE:
                self._queue = self._queue[-CONSOLE_QUEUE:]
            step = max(1, self.session.max_frame - 3)       # length(2) + type(1) of the frame
            while self._queue:
                if not self.session.console(bytes(self._queue[:step])):
                    break
                self._queue = self._queue[step:]
        finally:
            self._busy = False


def start(root=""):
    """Starts the BLE upload service when enabled. Returns the service or None (off, no radio, board without BLE)."""
    global _service
    cfg = load_config(root)
    if cfg is None:
        return None
    try:
        board = __import__("espbits.boards." + cfg.get("board", "iotbit"), None, None, ("x",))
        if not getattr(board, "HAS_BLE", False):
            return None
        import bluetooth
    except ImportError:
        return None
    _service = BleService(bluetooth, cfg, root)
    _service.begin()
    return _service
