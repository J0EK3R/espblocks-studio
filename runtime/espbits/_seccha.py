# _seccha.py - the secure channel of the wireless upload transports (contract: docs/secure-channel.md).
#
# AES-256-CTR + HMAC-SHA256 (16 byte tag), encrypt-then-MAC, a two nonce handshake, per-direction keys and a
# strictly increasing sequence number against replay. It is transport independent: a transport only moves the
# opaque envelopes produced here (ESP-NOW packets, MQTT messages, ...). Pure logic, testable on CPython and the
# MicroPython unix port; the editor side is editor/secure/*.ts and both use test/vectors/secure-vectors.json.
#
# The board never learns the access code, only `master` (PBKDF2 of the code, computed by the editor).

import os
import time

from espbits import _aes
from espbits._bleproto import hmac_sha256, same_bytes

VER = 1
HS1, HS2, DATA, BYE, BUSY = 1, 2, 3, 4, 5
TAG = 16
HEAD = 6                       # ver, type, seq u32
OVERHEAD = HEAD + TAG          # bytes an envelope adds to the plain stream bytes
SESSION_IDLE_MS = 30000        # an established session without valid DATA for this long may be taken over
BAD_LIMIT = 20                 # more bad messages per minute are dropped before any MAC work
DUP_LIMIT = 600                # more repeated (authentic) messages per minute are dropped too; see _data
CACHE_ENTRIES = 4              # requests whose sealed answers are kept to be sent again (see _Slot.remember)
CACHE_BYTES = 1200             # ... and at most this many bytes of sealed answers (RAM of an ESP32-S2)
RESEND_MAX = 4                 # an answer is sent again at most this often per cached request
BAD_WINDOW_MS = 60000

try:
    ticks_ms = time.ticks_ms
    ticks_diff = time.ticks_diff
except AttributeError:  # CPython
    def ticks_ms():
        """Milliseconds from a monotonic clock."""
        return int(time.monotonic() * 1000)

    def ticks_diff(a, b):
        """a - b (CPython clocks do not wrap)."""
        return a - b


def _u32(n):
    return n.to_bytes(4, "big")


def tag16(key, *parts):
    """First 16 bytes of HMAC-SHA256(key, parts concatenated)."""
    return hmac_sha256(key, b"".join(parts))[:TAG]


def hs_key(master):
    """Key of the handshake / presence messages."""
    return hmac_sha256(master, b"espblocks-hs-v1")


def derive(master, bid, cn, bn):
    """Session keys (enc/mac per direction) from the master key, the board id and both nonces."""
    prk = hmac_sha256(master, b"espblocks-session-v1" + bid.encode() + cn + bn)
    return {
        "enc_h2b": hmac_sha256(prk, b"eh\x01"), "mac_h2b": hmac_sha256(prk, b"mh\x01"),
        "enc_b2h": hmac_sha256(prk, b"eb\x01"), "mac_b2h": hmac_sha256(prk, b"mb\x01"),
    }


def seal(enc_key, mac_key, ftype, seq, plain=b""):
    """Builds an envelope: ver | type | seq | AES-CTR(plain) | tag."""
    ct = _aes.ctr_xor(enc_key, _u32(seq) + b"\x00" * 8, plain) if plain else b""
    head = bytes((VER, ftype)) + _u32(seq) + ct
    return head + tag16(mac_key, head)


def open_envelope(enc_key, mac_key, msg):
    """Checks the tag (constant time, before decrypting) and returns (type, seq, plain) or None."""
    if len(msg) < OVERHEAD or msg[0] != VER:
        return None
    if not same_bytes(msg[-TAG:], tag16(mac_key, msg[:-TAG])):
        return None
    seq = int.from_bytes(msg[2:6], "big")
    ct = msg[HEAD:-TAG]
    plain = _aes.ctr_xor(enc_key, _u32(seq) + b"\x00" * 8, ct) if ct else b""
    return msg[1], seq, plain


def beacon_tag(master, bid, body):
    """Authentication tag of a presence beacon (so lists only show boards of the user's profile)."""
    return tag16(hs_key(master), b"beacon", bid.encode(), body)


def build_hs1(master, bid, cn):
    """HS1 of the host (used by tests and as the reference for the editor)."""
    return bytes((VER, HS1)) + _u32(0) + cn + tag16(hs_key(master), b"hs1", bid.encode(), cn)


class _Slot:
    """Keys and counters of one handshake (pending) or one running session (established)."""

    def __init__(self, cn, bn, keys, now, src=None):
        self.src = src             # transport address of the host that opened it (ESP-NOW: its MAC), None when unknown
        self.cn = cn
        self.bn = bn
        self.keys = keys
        self.last_in = 0           # highest sequence number accepted from the host
        self.out = 0               # last sequence number sent to the host
        self.touched = now         # last valid DATA (or creation)
        self.hs2 = None            # the HS2 sent, repeated when the host repeats its HS1
        self.cache = []            # [seq, [sealed answers], resends] of the last requests, oldest first
        self.cache_bytes = 0

    def remember(self, seq, answers):
        """Keeps the sealed answers given to request `seq`, bounded by CACHE_ENTRIES and CACHE_BYTES (oldest dropped first).

        The answers are stored exactly as they were sent (same sequence numbers and nonces): sending them again is not a
        new message, it is the same message once more."""
        size = sum(len(a) for a in answers)
        if not answers or size > CACHE_BYTES:
            return
        self.cache.append([seq, answers, 0])
        self.cache_bytes += size
        while len(self.cache) > CACHE_ENTRIES or self.cache_bytes > CACHE_BYTES:
            self.cache_bytes -= sum(len(a) for a in self.cache.pop(0)[1])

    def lookup(self, seq):
        """The cache entry of request `seq`, or None."""
        for e in self.cache:
            if e[0] == seq:
                return e
        return None


class BoardChannel:
    """Board end of the secure channel. One established session at a time; a second host gets BUSY.

    `send(msg)` transmits a message to the host that is connected right now. `receive(msg, reply)` takes a message from
    the medium; `reply(msg)` sends back to the sender of THAT message (handshake answers and BUSY).
    Callbacks: `on_open()` when a session becomes established, `on_close()` when it ends, `on_stream(bytes)` for each
    decrypted stream message (one protocol frame per message).
    """

    def __init__(self, master, bid, send, clock=ticks_ms, urandom=os.urandom):
        self.master = master
        self.bid = bid
        self.send = send
        self.on_open = self.on_close = self.on_stream = None
        self._k_hs = hs_key(master)
        self._clock = clock
        self._rand = urandom
        self._pending = None
        self._est = None
        self._bad = 0
        self._dups = 0
        self._bad_start = clock()
        self._busy = False         # a request is being processed right now (see _data)
        self._rec = None           # while a request runs: the sealed answers it produces

    # ---- state ----
    @property
    def established(self):
        """True while a session is running."""
        return self._est is not None

    def poll(self):
        """Ends an established session that has been silent for SESSION_IDLE_MS. Returns True when it did."""
        if self._est is not None and ticks_diff(self._clock(), self._est.touched) > SESSION_IDLE_MS:
            self.close()
            return True
        return False

    def close(self):
        """Ends the established session (a handshake that is still pending stays valid)."""
        was = self._est is not None
        self._est = None
        if was and self.on_close:
            self.on_close()

    # ---- receiving ----
    def receive(self, msg, reply, src=None):
        """Handles one message from the medium. `src` identifies the sender on the medium (ESP-NOW: the MAC) when the
        transport knows it: the same sender may take over its own half dead session at once (see _handshake)."""
        if not self._allowed() or len(msg) < HEAD or msg[0] != VER:
            return
        ftype = msg[1]
        ok = False
        if ftype == HS1:
            ok = self._handshake(msg, reply, src)
        elif ftype in (DATA, BYE):
            ok = self._data(msg)
        if not ok:
            self._count_bad()

    def _allowed(self):
        """Flood guard: false while more than BAD_LIMIT bad or DUP_LIMIT repeated messages arrived in the last minute."""
        now = self._clock()
        if ticks_diff(now, self._bad_start) > BAD_WINDOW_MS:
            self._bad = 0
            self._dups = 0
            self._bad_start = now
        return self._bad <= BAD_LIMIT and self._dups <= DUP_LIMIT

    def _count_bad(self):
        self._bad += 1

    def _handshake(self, msg, reply, src=None):
        """HS1: verify, refuse (BUSY) while another session is alive, else answer with HS2 and wait for DATA.

        A session is "alive" for SESSION_IDLE_MS after its last DATA. A host whose BYE was lost (a message on the air is
        not guaranteed to arrive) would then lock itself out for 30 s, so a new HS1 from the same sender as the
        established session replaces it at once. The HS1 tag still proves that the sender knows the access code."""
        if len(msg) != HEAD + 16 + TAG:
            return False
        cn = bytes(msg[HEAD:HEAD + 16])
        if not same_bytes(msg[-TAG:], tag16(self._k_hs, b"hs1", self.bid.encode(), cn)):
            return False
        now = self._clock()
        if self._pending is not None and self._pending.cn == cn:
            reply(self._pending.hs2)               # the host repeated its HS1: our HS2 was lost
            return True
        same_host = src is not None and self._est is not None and self._est.src == src
        if self._est is not None and not same_host and ticks_diff(now, self._est.touched) <= SESSION_IDLE_MS:
            reply(bytes((VER, BUSY)) + _u32(0) + cn + tag16(self._k_hs, b"busy", self.bid.encode(), cn))
            return True
        bn = self._rand(16)
        slot = _Slot(cn, bn, derive(self.master, self.bid, cn, bn), now, src)
        slot.hs2 = bytes((VER, HS2)) + _u32(0) + cn + bn + tag16(self._k_hs, b"hs2", self.bid.encode(), cn, bn)
        self._pending = slot                       # an unused pending slot is harmless: it is replaced by the next HS1
        reply(slot.hs2)
        return True

    def _data(self, msg):
        """DATA / BYE: tried against the established session first, then against the pending handshake."""
        for name in ("_est", "_pending"):
            slot = getattr(self, name)
            if slot is None:
                continue
            r = open_envelope(slot.keys["enc_h2b"], slot.keys["mac_h2b"], msg)
            if r is None:
                # An ESP32-S2 hands some packets over zero padded and the radio layer cuts the zeros off again; that also cuts
                # a real zero byte at the end of the tag (1 in 256). Put one back before the message is called bad.
                r = open_envelope(slot.keys["enc_h2b"], slot.keys["mac_h2b"], bytes(msg) + b"\x00")
            if r is None:
                continue
            ftype, seq, plain = r
            if seq <= slot.last_in:
                # Replayed or reordered, but authentic. Not "bad": the radio stick sends a message again when the board's
                # ACK got lost, so a healthy session produces repeats (measured: 20 bad messages per minute, the flood
                # guard's limit, within one upload, after which the board ignored everything for the rest of the minute).
                self._dups += 1
                self._resend(slot, seq)
                return True
            if self._busy:
                self._dups += 1                    # a message that arrives while another is processed: never run two at once
                return True
            slot.last_in = seq
            slot.touched = self._clock()
            if name == "_pending":
                self._promote()
            if ftype == BYE:
                self.close()
            elif self.on_stream and plain:
                self._run(slot, seq, plain)
            return True
        return False

    def _run(self, slot, seq, plain):
        """Hands one request to the protocol and remembers the sealed answers it produced, so that a repeat of the request
        (the host sends the identical message again when it heard nothing) gets the same answers without running it twice."""
        self._busy = True
        self._rec = []
        try:
            self.on_stream(plain)
        finally:
            rec, self._rec, self._busy = self._rec, None, False
        if slot is self._est:
            slot.remember(seq, rec)

    def _resend(self, slot, seq):
        """An authentic repeat of a request that was already processed: send its recorded answers once more (nothing runs again).

        Only frames that passed the tag check and are older than the newest request get here, and only the recorded sealed
        bytes go out, so a replayed frame can cause nothing but the same answer again; the number is bounded per request."""
        entry = slot.lookup(seq) if slot is self._est else None
        if entry is None or entry[2] >= RESEND_MAX:
            return
        entry[2] += 1
        for answer in entry[1]:
            self.send(answer)

    def _promote(self):
        """The first valid DATA of a fresh handshake: it becomes the session (the old one ends)."""
        old = self._est is not None
        self._est, self._pending = self._pending, None
        if old and self.on_close:
            self.on_close()
        if self.on_open:
            self.on_open()

    # ---- sending ----
    def send_stream(self, plain):
        """Seals one stream message for the host. Returns False when no session is established."""
        slot = self._est
        if slot is None:
            return False
        slot.out += 1
        sealed = seal(slot.keys["enc_b2h"], slot.keys["mac_b2h"], DATA, slot.out, plain)
        if self._rec is not None:
            self._rec.append(sealed)               # an answer to the request that is running (see _run)
        self.send(sealed)
        return True


BOARD_CODES = {"iotbit": 1, "matrixbit": 2, "webbitv2": 3, "foxbit": 4}


def beacon_body(board, name, fw, channel):
    """Presence body (authenticated by beacon_tag): board code u8, name, runtime version, channel (strings length prefixed)."""
    n, f = name.encode()[:32], fw.encode()[:32]
    return bytes((BOARD_CODES.get(board, 0), len(n))) + n + bytes((len(f),)) + f + bytes((channel,))
