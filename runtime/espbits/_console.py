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
_failed = False                 # the tee could not be installed (reported once, never retried)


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


def _install():
    """Installs the tee on the first free os.dupterm slot; returns True when it is in place.

    Slot 1 is preferred (slot 0 is the USB / UART REPL on most ports). The ESP32-S2 build only has slot 0, which is
    empty there (its native USB console is separate): slot 0 is used then, but only when it is free. A slot that was
    occupied is given back unchanged.
    """
    tee = _Tee()
    try:
        _dupterm(tee, 1)
        return True
    except ValueError:                                    # "invalid dupterm index": this port has no slot 1
        pass
    previous = _dupterm(tee, 0)
    if previous is not None:
        _dupterm(previous, 0)                             # slot 0 belongs to something else: put it back, no tee
        return False
    return True


def add_sink(sink):
    """Registers a sink and installs the tee once. A tee that cannot be installed never raises: the transport keeps
    working without console forwarding and one short message is printed."""
    global _installed, _failed
    _sinks.append(sink)
    if _installed or _failed or not _dupterm:
        return
    try:
        _installed = _install()
        why = "no free dupterm slot"
    except Exception as e:                                # e.g. OSError / TypeError of an unusual port
        why = str(e)
    if not _installed:
        _failed = True
        print("espbits: console output is not forwarded to the upload transport (%s)" % why)


def reset():
    """Forgets the sinks and the installed state (tests)."""
    global _installed, _failed
    del _sinks[:]
    _installed = False
    _failed = False
