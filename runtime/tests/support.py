# support.py - helpers shared by all runtime tests (run under CPython/pytest and under the
# MicroPython unix port, so only plain functions and asserts are used).

import sys
import time

# Install the fake hardware modules under the names the runtime imports. MicroPython's unix
# port has built-in modules (e.g. `machine`) that win over MICROPYPATH, hence sys.modules.
import fake_machine
import fake_neopixel
import fake_network
sys.modules["machine"] = fake_machine
sys.modules["neopixel"] = fake_neopixel
sys.modules["network"] = fake_network

if not hasattr(time, "sleep_ms"):  # CPython: add the MicroPython time functions
    time.sleep_ms = lambda ms: time.sleep(ms / 1000)
    time.sleep_us = lambda us: time.sleep(us / 1000000)
    time.ticks_ms = lambda: int(time.monotonic() * 1000) & 0x3FFFFFFF
    time.ticks_add = lambda t, d: (t + d) & 0x3FFFFFFF
    time.ticks_diff = lambda a, b: ((a - b + 0x20000000) & 0x3FFFFFFF) - 0x20000000


import gc
if not hasattr(gc, "mem_free"):  # CPython: MicroPython's heap statistics
    gc.mem_free = lambda: 100000


def fresh():
    """Forgets all espbits modules and fake hardware state; returns the _trace module."""
    for name in [m for m in sys.modules if m == "espbits" or m.startswith("espbits.")]:
        del sys.modules[name]
    fake_machine.reset_all()
    fake_neopixel.NeoPixel.instances[:] = []
    fake_network.WLAN.instances[:] = []
    from espbits import _trace, _sched
    _trace.sink = []
    _sched.reset()
    return _trace


def wait_for(cond, timeout_ms=5000):
    """Polls cond() until true or timeout; returns the last value."""
    end = time.ticks_add(time.ticks_ms(), timeout_ms)
    while time.ticks_diff(end, time.ticks_ms()) > 0:
        if cond():
            return True
        time.sleep_ms(2)
    return cond()


def trace():
    """Returns the hardware trace list of the current (fresh) runtime."""
    return sys.modules["espbits._trace"].sink


def raises(exc, fn, *args):
    """Calls fn(*args), asserts that it raises exc and returns the message text."""
    try:
        fn(*args)
    except exc as e:
        return str(e)
    raise AssertionError("expected %s" % exc)
