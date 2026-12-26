# led.py - the on-board WS2812B RGB LEDs (NeoPixel on one pin): three LEDs, or the LED matrix of the
# Web-bit V2 (5x5) and the Fox:bit (7x5): then LED index = y * columns + x and the plot blocks are available.
# Optional board constants: MATRIX_ORDER / MATRIX_FLIP_X / MATRIX_FLIP_Y (physical pixel order) and LED_MAX_SUM
# (current limit).

import machine
import neopixel
from espbits import _board, _sched, _trace

_np = None
_colors = None
_brightness = 255
_perm = None        # logical -> physical pixel position (None = identity), see _board.matrix_perm
_max_sum = 0        # limit of the sum of all channel values after brightness (0 = no limit)


def _ensure():
    """Creates the NeoPixel object on first use."""
    global _np, _colors, _brightness, _perm, _max_sum
    if _np is None:
        with _sched.init_lock:
            if _np is None:
                c = _board.cfg()
                _brightness = c.LED_BRIGHTNESS
                _perm = _board.matrix_perm(c)
                _max_sum = getattr(c, "LED_MAX_SUM", 0)
                _colors = [0] * c.LED_COUNT
                _sched.add_cleanup(_off)
                _np = neopixel.NeoPixel(machine.Pin(c.LED_PIN), c.LED_COUNT)   # published last
    return _np


def _clamp(v):
    """Rounds and limits a colour channel to 0..255."""
    v = int(v + 0.5)
    return 0 if v < 0 else 255 if v > 255 else v


def _show():
    """Applies brightness and writes all pixels under the bus lock."""
    np = _ensure()
    px = []
    total = 0
    for c in _colors:
        r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
        r, g, b = r * _brightness // 255, g * _brightness // 255, b * _brightness // 255
        px.append((r, g, b))
        total += r + g + b
    if _max_sum and total > _max_sum:
        # current limit: scale every channel by the same factor (integer math)
        px = [(r * _max_sum // total, g * _max_sum // total, b * _max_sum // total) for r, g, b in px]
    for i, p in enumerate(px):
        np[i if _perm is None else _perm[i]] = p
    _sched.bus_lock.acquire()
    try:
        np.write()
    finally:
        _sched.bus_lock.release()


def set_color(index, color):
    """Sets LED `index` (0..2) to 0xRRGGBB."""
    _ensure()
    index = int(index)
    if index < 0 or index >= len(_colors):
        return
    _trace.rec("led.set", index, int(color))
    _colors[index] = int(color)
    _show()


def set_frame(colors):
    """Replaces all LED colours at once (used by the matrix text scroller; no trace entries)."""
    _ensure()
    _colors[:] = colors
    _show()


def _check_xy(x, y):
    """Returns the pixel index of matrix position (x, y); raises when the board has no matrix or the
    position is outside it."""
    _board.need("MATRIX", "LED matrix")
    cols, rows = _board.cfg().MATRIX
    x, y = int(x), int(y)
    if x < 0 or y < 0 or x >= cols or y >= rows:
        raise ValueError("LED position (%d, %d) is outside the %dx%d matrix" % (x, y, cols, rows))
    return y * cols + x


def plot_color(x, y, color):
    """Lights the matrix pixel (x, y) in a colour."""
    i = _check_xy(x, y)
    _ensure()
    _trace.rec("led.plot", int(x), int(y), int(color))
    _colors[i] = int(color)
    _show()


def unplot(x, y):
    """Switches the matrix pixel (x, y) off."""
    i = _check_xy(x, y)
    _ensure()
    _trace.rec("led.plot", int(x), int(y), 0)
    _colors[i] = 0
    _show()


def show_color(color):
    """Sets all LEDs to the colour."""
    for i in range(_board.cfg().LED_COUNT):
        set_color(i, color)


def rgb(red, green, blue):
    """Builds a 0xRRGGBB colour."""
    return (_clamp(red) << 16) | (_clamp(green) << 8) | _clamp(blue)


def colors(color):
    """Colour picker block: returns the chosen colour unchanged."""
    return int(color)


def set_brightness(brightness):
    """Sets the global brightness 0..255."""
    global _brightness
    _ensure()
    _brightness = _clamp(brightness)
    _trace.rec("led.brightness", _brightness)
    _show()


def rainbow():
    """Red, green, blue on the three LEDs."""
    set_color(0, 0xFF0000)
    set_color(1, 0x00FF00)
    set_color(2, 0x0000FF)


def _off():
    """Switches all LEDs off without a trace entry (used when the program stops)."""
    for i in range(len(_colors)):
        _colors[i] = 0
    _show()


def clear():
    """Turns all LEDs off."""
    show_color(0)
