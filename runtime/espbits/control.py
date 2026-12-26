# control.py - running time, reset, background tasks; serial.py and console.py live next to it.

import time
from espbits import _sched

_start = time.ticks_ms()


def millis():
    """Milliseconds since the runtime was loaded."""
    return time.ticks_diff(time.ticks_ms(), _start)


def reset():
    """Hard reset of the board."""
    import machine
    machine.reset()


def in_background(fn):
    """Runs fn once in a background task."""
    _sched.in_background(fn)
