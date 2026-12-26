# _console.py - the one os.dupterm tee that copies program output to the wireless upload transports.
#
# Every transport owns a `Sink`: a small bounded byte queue. The tee only APPENDS to the sinks (any thread, never
# blocks on a radio, never prints); the transport empties its sink from its own step(), so a slow link or a transport
# problem cannot stall or recurse into the user's print(). When a sink is full the oldest bytes are dropped.

import io
import os
import _thread

SINK_CAP = 1024                 # bytes remembered per sink

# indirection the tests replace (attributes of built-in modules cannot be assigned on the MicroPython unix port)
_dupterm = getattr(os, "dupterm", None)

_sinks = []
_installed = False


class Sink:
    """Bounded FIFO of console bytes with a lock (user threads append, the transport thread takes)."""

    def __init__(self, cap=SINK_CAP):
        self.cap = cap
        self._buf = bytearray()
        self._lock = _thread.allocate_lock()

    def put(self, data):
        """Appends data; keeps only the newest `cap` bytes."""
        with self._lock:
            self._buf += data
            if len(self._buf) > self.cap:
                self._buf = self._buf[-self.cap:]

    def peek(self, n):
        """Up to n bytes from the front without removing them."""
        with self._lock:
            return bytes(self._buf[:n])

    def drop(self, n):
        """Removes n bytes from the front."""
        with self._lock:
            self._buf = self._buf[n:]

    def clear(self):
        """Forgets everything (output while nobody listens)."""
        with self._lock:
            self._buf = bytearray()

    def __len__(self):
        return len(self._buf)


class _Tee(io.IOBase):
    """Stream for os.dupterm: copies everything the program prints into the sinks."""

    def write(self, data):
        """Called by MicroPython with the bytes that go to the terminal."""
        data = bytes(data)
        for s in _sinks:
            s.put(data)
        return len(data)

    def readinto(self, buf):
        """No input over this channel (STOP is a protocol command)."""
        return None


def add_sink(sink):
    """Registers a sink and installs the tee on slot 1 once (slot 0, the USB REPL, keeps working)."""
    global _installed
    _sinks.append(sink)
    if not _installed and _dupterm:
        _dupterm(_Tee(), 1)
        _installed = True


def reset():
    """Forgets the sinks and the installed state (tests)."""
    global _installed
    del _sinks[:]
    _installed = False
