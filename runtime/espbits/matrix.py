# matrix.py - text on the 5x5 LED matrix of the Web-bit V2 (the board has no OLED).
#
# Used by basic.show_string / show_number / clear_screen when the board table has a MATRIX.
# Text longer than one character scrolls in from the right like on the micro:bit and the call
# returns when the last column has left the display. Frames do not write trace entries;
# the whole call is one "matrix.text" entry.

from espbits import _board, _sched, _trace, led

TEXT_COLOR = 0xFF0000       # red, like the micro:bit display
SCROLL_MS = 100             # time per scroll step (one column)


def columns(text):
    """Returns the column bit masks of a text: 5 columns per character plus one gap column
    (bit 0 = top row). Lower case letters use the capital glyph."""
    from espbits import _font5
    out = []
    for ch in text:
        glyph = _font5.GLYPHS.get(ch.upper(), _font5.UNKNOWN)
        for x in range(5):
            out.append(sum(1 << y for y in range(5) if glyph[y * 5 + x] == "#"))
        out.append(0)
    return out


def _draw(window):
    """Shows five column masks on the matrix."""
    led.set_frame([TEXT_COLOR if (window[x] >> y) & 1 else 0 for y in range(5) for x in range(5)])


def show_string(text):
    """Shows a text: one character statically, longer text scrolling."""
    _board.need("MATRIX", "LED matrix")
    text = str(text)
    _trace.rec("matrix.text", text)
    cols = columns(text)
    if len(text) == 1:
        _draw(cols[:5])
        return
    for offset in range(len(cols) + 5):
        # the window starts with only the first column at its right edge and ends empty
        _draw([cols[offset - 4 + x] if 0 <= offset - 4 + x < len(cols) else 0 for x in range(5)])
        _sched.pause(SCROLL_MS)


def clear():
    """Switches all matrix pixels off."""
    _board.need("MATRIX", "LED matrix")
    _trace.rec("matrix.clear")
    led.set_frame([0] * 25)
