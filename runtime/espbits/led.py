# led.py - the three WS2812B RGB LEDs of the board (NeoPixel on one pin).

import machine
import neopixel
from espbits import _board, _sched, _trace

_np = None
_colors = None
_brightness = 255


def _ensure():
    """Creates the NeoPixel object on first use."""
    global _np, _colors
    if _np is None:
        with _sched.init_lock:
            if _np is None:
                c = _board.cfg()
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
    for i, c in enumerate(_colors):
        r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
        np[i] = (r * _brightness // 255, g * _brightness // 255, b * _brightness // 255)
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
