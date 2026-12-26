# host_sim.py - the editor's end of the secure channel and the upload protocol in Python, for the runtime tests.
#
# `HostChannel` does what editor/secure/channel.ts does (handshake, sealing, replay counter); `frames()` splits a
# decrypted stream into protocol frames; `put_file()` builds the frames of one file upload like the editor does.
import hashlib
import os
import struct

from espbits import _bleproto as bp
from espbits import _seccha as sc


class HostChannel:
    """Host side of the secure channel."""

    def __init__(self, master, bid, cn=None):
        self.master = master
        self.bid = bid
        self.cn = cn or os.urandom(16)
        self.keys = None
        self.out = 0
        self.last_in = 0

    def hs1(self):
        """The handshake request."""
        return sc.build_hs1(self.master, self.bid, self.cn)

    def on_reply(self, msg):
        """Handles HS2 (returns "hs2") or BUSY (returns "busy"); anything else or a bad tag returns None."""
        kh = sc.hs_key(self.master)
        if len(msg) == 6 + 16 + 16 + 16 and msg[1] == sc.HS2 and msg[6:22] == self.cn:
            bn = bytes(msg[22:38])
            if msg[-16:] != sc.tag16(kh, b"hs2", self.bid.encode(), self.cn, bn):
                return None
            self.keys = sc.derive(self.master, self.bid, self.cn, bn)
            return "hs2"
        if len(msg) == 6 + 16 + 16 and msg[1] == sc.BUSY and msg[6:22] == self.cn:
            return "busy" if msg[-16:] == sc.tag16(kh, b"busy", self.bid.encode(), self.cn) else None
        return None

    def seal(self, plain, ftype=sc.DATA):
        """A host -> board envelope."""
        self.out += 1
        return sc.seal(self.keys["enc_h2b"], self.keys["mac_h2b"], ftype, self.out, plain)

    def open(self, msg):
        """A board -> host envelope: returns the plain bytes or None (bad tag, replay)."""
        r = sc.open_envelope(self.keys["enc_b2h"], self.keys["mac_b2h"], msg)
        if r is None or r[1] <= self.last_in:
            return None
        self.last_in = r[1]
        return r[2]


def frames(stream):
    """Splits concatenated protocol frames into [(type, payload)]."""
    out = []
    stream = bytes(stream)
    while stream:
        n = stream[0] | (stream[1] << 8)
        out.append((stream[2], stream[3:2 + n]))
        stream = stream[2 + n:]
    return out


def file_frames(path, data, chunk=100):
    """The frames of a file upload: FILE_BEGIN, DATA..., sync DATA, FILE_END."""
    sha = hashlib.sha256(data).digest()
    out = [bp.frame(bp.FILE_BEGIN, struct.pack("<I", len(data)) + sha + path.encode())]
    off = 0
    while off < len(data):
        part = data[off:off + chunk]
        out.append(bp.frame(bp.DATA, struct.pack("<II", off, bp.crc32(part)) + part))
        off += len(part)
    out.append(bp.frame(bp.DATA, struct.pack("<II", off, bp.crc32(b""))))
    out.append(bp.frame(bp.FILE_END))
    return out
