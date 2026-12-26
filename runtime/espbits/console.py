# console.py - console.log() of the JavaScript/Python views.

from espbits import _trace


def log(text):
    """Prints a line to the console."""
    text = str(text)
    _trace.rec("console", text)
    print(text)
