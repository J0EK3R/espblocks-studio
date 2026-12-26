# basic.py - "Basic" blocks: text on the OLED, pause, forever.

from espbits import _sched, _fmt, oled

COLS = 16
ROWS = 8


def show_string(text):
    """Clears the OLED and writes text wrapped at 16 characters per line."""
    text = str(text)
    oled.clear()
    row = 0
    while row * COLS < len(text) and row < ROWS:
        oled.show_text(text[row * COLS:(row + 1) * COLS], 0, row * 8)
        row += 1


def show_number(value):
    """Shows a number like show_string."""
    show_string(_fmt.num(value))


def clear_screen():
    """Clears the OLED."""
    oled.clear()


def pause(ms):
    """Pauses the calling task."""
    _sched.pause(ms)


def forever(fn):
    """Runs fn repeatedly in the background."""
    _sched.forever(fn)
