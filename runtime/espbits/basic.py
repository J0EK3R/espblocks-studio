# basic.py - "Basic" blocks: text on the OLED (or the LED matrix), pause, forever.

from espbits import _board, _sched, _fmt, oled

COLS = 16
ROWS = 8


def show_string(text):
    """Clears the OLED and writes text wrapped at 16 characters per line (scrolls on the LED matrix
    of boards that have one instead of an OLED)."""
    if _board.cfg().MATRIX:
        from espbits import matrix
        matrix.show_string(text)
        return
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
    """Clears the OLED (or the LED matrix)."""
    if _board.cfg().MATRIX:
        from espbits import matrix
        matrix.clear()
        return
    oled.clear()


def pause(ms):
    """Pauses the calling task."""
    _sched.pause(ms)


def forever(fn):
    """Runs fn repeatedly in the background."""
    _sched.forever(fn)
