# _bridge.py - the "radio stick" role: a board on USB that relays between Web Serial (the editor) and ESP-NOW.
#
# Enabled by /bridge.json {"enabled": true, "rfchan": 1}, written over USB by the editor. boot.run() then runs this
# module INSTEAD of the program (button B at power-up = safe mode, no stick). The stick holds no secret: the editor
# keeps the end-to-end secure channel with the target board, the stick only moves opaque envelopes
# (docs/espnow-bridge-protocol.md is the contract for the serial frames below).
#
# Serial frame: 0xE5 0xB1 | length u16 LE (= 1 + payload) | type u8 | payload | CRC-32 LE over type + payload.
# Garbage between frames is skipped (resynchronisation on the magic bytes). Three 0x03 bytes outside a frame (three
# times Ctrl-C) or an EXIT frame leave the role, so the stick itself can be flashed or updated over USB.

import struct
import sys
import time

from espbits import _bleproto, _enowcore

MAGIC = b"\xe5\xb1"
MAX_PAYLOAD = 300
SCAN_CHANNELS = 13

# requests (editor -> stick); replies are the request type + 0x80
HELLO, SCAN, OPEN, TX, CLOSE, SETCHAN, EXIT = 1, 2, 3, 4, 5, 6, 7
# events and errors (stick -> editor)
RX, BEACON, ERROR = 0xA0, 0xA1, 0xFF
SCAN_DONE = SCAN + 0x80

E_BAD, E_CHANNEL, E_STATE = 1, 2, 3

ROLE_STICK = 1
PROTO = 1
TX_TRIES = 3                  # the MAC already retries; the stick tries a failed unicast this often in total
KIND_PROBE, KIND_BEACON, KIND_MSG = 1, 2, 3

# indirections the tests replace (attributes of built-in modules cannot be assigned on the MicroPython unix port)
_sleep_ms = time.sleep_ms
MAX_SWEEPS = 5            # a SCAN request may not block the serial loop (and its EXIT) for minutes
KBD_INTR_OFF = -1         # micropython.kbd_intr(-1): a 0x03 byte is data, not Ctrl-C
KBD_INTR_ON = 3           # the default: 0x03 raises KeyboardInterrupt
_ticks_ms = time.ticks_ms


def encode(ftype, payload=b""):
    """One serial frame."""
    body = bytes((ftype,)) + payload
    return MAGIC + struct.pack("<H", len(body)) + body + struct.pack("<I", _bleproto.crc32(body))


class Parser:
    """Re-assembles serial frames from a byte stream, skipping garbage; counts the Ctrl-C bytes that ask to leave."""

    def __init__(self):
        self._buf = bytearray()
        self.bad = 0              # frames dropped for a wrong length or CRC
        self.exit_requested = False
        self._ctrl = 0            # Ctrl-C bytes in a row between frames

    def feed(self, data):
        """Adds bytes; returns the frames that are complete now as [(type, payload)]."""
        self._buf += data
        out = []
        while True:
            i = self._buf.find(MAGIC)
            if i < 0:
                # keep a trailing 0xE5 that may be the first byte of the magic; look for Ctrl-C in the rest
                keep = 1 if self._buf[-1:] == b"\xe5" else 0
                self._note_ctrl_c(self._buf[:len(self._buf) - keep])
                self._buf = self._buf[len(self._buf) - keep:]
                return out
            self._note_ctrl_c(self._buf[:i])
            self._buf = self._buf[i:]
            if len(self._buf) < 4:
                return out
            n = self._buf[2] | (self._buf[3] << 8)
            if n < 1 or n > MAX_PAYLOAD + 1:
                self.bad += 1
                self._buf = self._buf[2:]          # not a frame: skip the magic and look further
                continue
            if len(self._buf) < 4 + n + 4:
                return out
            body = bytes(self._buf[4:4 + n])
            crc = struct.unpack("<I", self._buf[4 + n:8 + n])[0]
            if crc != _bleproto.crc32(body):
                self.bad += 1
                self._buf = self._buf[2:]
                continue
            self._buf = self._buf[8 + n:]
            self._ctrl = 0
            out.append((body[0], body[1:]))

    def _note_ctrl_c(self, garbage):
        """Three 0x03 in a row between frames (also across reads) = leave the stick role."""
        for b in garbage:
            self._ctrl = self._ctrl + 1 if b == 3 else 0
            if self._ctrl >= 3:
                self.exit_requested = True


class Bridge:
    """Request handling and radio relay. `write(bytes)` sends serial bytes to the editor."""

    def __init__(self, core, write, version=""):
        self.core = core
        self._write = write
        self.version = version
        self.parser = Parser()
        self.peer = None          # MAC of the opened target
        self.running = True
        self._nonce = 0

    def _emit(self, ftype, payload=b""):
        self._write(encode(ftype, payload))

    def _error(self, code, text=""):
        self._emit(ERROR, bytes((code,)) + text.encode())

    # ---- serial input ----
    def feed(self, data):
        """Handles serial bytes from the editor."""
        for ftype, payload in self.parser.feed(data):
            try:
                self._request(ftype, payload)
            except (ValueError, IndexError, OSError):
                self._error(E_BAD)
        if self.parser.exit_requested:
            self.running = False

    def _request(self, ftype, p):
        if ftype == HELLO:
            self._emit(HELLO + 0x80, bytes((ROLE_STICK, PROTO, self.core.channel())) + self.core.mac() + self.version.encode()[:32])
        elif ftype == SCAN:
            self._scan(p[0] if p else 3, p[1] if len(p) > 1 else 40)
        elif ftype == OPEN and len(p) == 7:
            self._open(bytes(p[:6]), p[6])
        elif ftype == TX and len(p) > 6:
            self._tx(bytes(p[:6]), bytes(p[6:]))
        elif ftype == CLOSE and len(p) == 6:
            self.core.forget(bytes(p[:6]))
            if self.peer == bytes(p[:6]):
                self.peer = None
            self._emit(CLOSE + 0x80)
        elif ftype == SETCHAN and len(p) == 1:
            self._setchan(p[0])
        elif ftype == EXIT and not p:
            self._emit(EXIT + 0x80)
            self.running = False
        else:
            self._error(E_BAD)

    # ---- requests ----
    def _setchan(self, ch):
        if not 1 <= ch <= SCAN_CHANNELS or not self.core.set_channel(ch):
            return self._error(E_CHANNEL)
        self._emit(SETCHAN + 0x80, bytes((ch,)))

    def _open(self, mac, ch):
        if not 1 <= ch <= SCAN_CHANNELS or not self.core.set_channel(ch):
            return self._error(E_CHANNEL)
        self.core._peer(mac)
        self.peer = mac
        self._emit(OPEN + 0x80, bytes((ch,)))

    def _tx(self, mac, data):
        packet = bytes((_enowcore.MAGIC_UPLOAD, KIND_MSG)) + data
        ok = 0
        tries = 0
        while tries < TX_TRIES and not ok:
            tries += 1
            ok = 1 if self.core.send(mac, packet) else 0
        self._emit(TX + 0x80, mac + bytes((ok, tries)))

    def _scan(self, sweeps, dwell_ms):
        """Probes channels 1..13 `sweeps` times and forwards every beacon (the editor verifies the tags)."""
        home = self.core.channel()
        sweeps = min(max(1, sweeps), MAX_SWEEPS)
        for _ in range(sweeps):
            for ch in range(1, SCAN_CHANNELS + 1):
                self.core.set_channel(ch)
                self._nonce = (self._nonce + 1) & 0xFFFFFFFF
                self.core.send(_enowcore.BROADCAST, bytes((_enowcore.MAGIC_UPLOAD, KIND_PROBE)) + struct.pack(">I", self._nonce))
                self._collect(dwell_ms, ch)
        self.core.set_channel(home)
        self._emit(SCAN_DONE, bytes((sweeps & 0xFF,)))

    def _collect(self, dwell_ms, ch):
        """Waits dwell_ms and relays the beacons that arrive (BEACON events carry mac, rssi, channel, body + tag)."""
        end = time.ticks_add(_ticks_ms(), dwell_ms)
        while time.ticks_diff(end, _ticks_ms()) > 0:
            self.core.poll()
            for mac, pkt, rssi in self.core.take(_enowcore.MAGIC_UPLOAD):
                if len(pkt) > 2 and pkt[1] == KIND_BEACON:
                    self._emit(BEACON, mac + struct.pack("<bB", rssi if rssi is not None else -127, ch) + pkt[2:])
            _sleep_ms(2)

    # ---- radio input ----
    def pump(self):
        """Relays secure messages from the opened target to the editor."""
        self.core.poll()
        for mac, pkt, rssi in self.core.take(_enowcore.MAGIC_UPLOAD):
            if len(pkt) > 2 and pkt[1] == KIND_MSG and mac == self.peer:
                self._emit(RX, mac + struct.pack("<b", rssi if rssi is not None else -127) + pkt[2:])


class SerialIO:
    """The board's USB serial as binary streams (the REPL is detached while the stick runs)."""

    def __init__(self):
        import os
        import select
        self._poll = select.poll()
        self._poll.register(sys.stdin, select.POLLIN)
        self._os = os
        self._saved = None
        # Binary frames contain 0x03 bytes by chance; without this the port raises KeyboardInterrupt in the middle of a
        # frame. The way back to the REPL is the EXIT request, three 0x03 bytes outside a frame (parsed by Bridge as data)
        # or button B at power-up (safe mode), none of which needs a real Ctrl-C.
        self._kbd = None
        try:
            import micropython
            micropython.kbd_intr(KBD_INTR_OFF)
            self._kbd = micropython
        except (ImportError, AttributeError):
            pass
        try:
            self._saved = os.dupterm(None)       # no REPL on the port: our binary frames must not be interpreted
        except (AttributeError, OSError, ValueError):
            pass

    def read(self):
        """Bytes waiting on the port (at most 256), without blocking."""
        out = bytearray()
        while len(out) < 256 and self._poll.poll(0):
            b = sys.stdin.buffer.read(1)
            if not b:
                break
            out += b
        return bytes(out)

    def write(self, data):
        """Writes bytes to the port."""
        sys.stdout.buffer.write(data)
        try:
            sys.stdout.buffer.flush()
        except AttributeError:
            pass

    def close(self):
        """Gives the port back to the REPL (and Ctrl-C back to its normal meaning)."""
        if self._kbd is not None:
            self._kbd.kbd_intr(KBD_INTR_ON)
            self._kbd = None
        try:
            self._os.dupterm(self._saved)
        except (AttributeError, OSError, ValueError):
            pass


def _version():
    """The runtime version for HELLO."""
    try:
        with open("/lib/espbits/VERSION") as f:
            return f.read().strip()
    except OSError:
        return ""


def run(cfg, io=None, core=None):
    """The stick loop. Returns when EXIT (or three Ctrl-C) ended the role."""
    core = core or _enowcore.get()
    core.ensure(int(cfg.get("rfchan", 1)))
    io = io or SerialIO()
    bridge = Bridge(core, io.write, _version())
    try:
        while bridge.running:
            data = io.read()
            if data:
                bridge.feed(data)
            bridge.pump()
            _sleep_ms(2)
    finally:
        io.close()
