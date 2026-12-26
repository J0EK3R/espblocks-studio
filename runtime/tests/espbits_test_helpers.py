# espbits_test_helpers.py - small helpers for tests that need a real directory (works under CPython and MicroPython).
import os


def tmp_root():
    """Creates a fresh empty directory below the system temp dir and returns its path."""
    base = "/tmp/espbits-test-%d" % (os.getpid() if hasattr(os, "getpid") else 0)
    try:
        os.mkdir(base)
    except OSError:
        pass
    n = 0
    while True:
        path = "%s/%d" % (base, n)
        try:
            os.mkdir(path)
            return path
        except OSError:
            n += 1
