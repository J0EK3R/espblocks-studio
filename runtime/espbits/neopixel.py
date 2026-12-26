# neopixel.py - external WS2812 / NeoPixel strips on any free edge pin.
#
# `create()` checks the pin (pins.resolve / pins.claim), the strip keeps the colours as
# 0xRRGGBB integers and applies the brightness when it is shown. Colour maths (hue to RGB,
# gradient, brightness) is the same arithmetic as in sim/api.ts so that both traces match.
# The three LEDs on the board itself are in led.py.

import math
import neopixel as _hw      # MicroPython's driver (the tests install a fake under this name)
import machine
from espbits import _sched, _trace, pins

MAX_PIXELS = 300
_created = 0         # number of strips created so far (makes the pin claim owner unique)
GRB = 1
RGB = 2
_SECTORS = ((0, 1, 2), (1, 0, 2), (2, 0, 1), (2, 1, 0), (1, 2, 0), (0, 2, 1))   # see _hue_to_rgb


def _round(v):
    """Rounds half up like JavaScript Math.round for positive values."""
    return int(math.floor(v + 0.5))


def _hue_to_rgb(hue):
    """Full saturation, half lightness colour of a hue (degrees) as 0xRRGGBB."""
    hue = ((hue % 360) + 360) % 360
    sector = int(hue / 60)
    ramp = _round((1 - abs((hue / 60) % 2 - 1)) * 255)
    # per sector: which of (255, ramp, 0) goes to red, green and blue
    values = (255, ramp, 0)
    r, g, b = [values[i] for i in _SECTORS[sector]]
    return (r << 16) | (g << 8) | b


def _lerp(a, b, t):
    """Linear mix of two 0..255 channel values."""
    return _round(a + (b - a) * t)


class Strip:
    """A NeoPixel strip on one pin (blocks: neopixel.Strip.*)."""

    def __init__(self, edge_pin, count, mode):
        gpio = pins.resolve(edge_pin, "out")
        # the owner text is unique per strip: a second strip on the same pin is refused
        global _created
        _created += 1
        pins.claim(gpio, "NeoPixel strip %d on P%d" % (_created, int(edge_pin)))
        self.edge = int(edge_pin)
        self.count = count
        self.mode = mode
        self.brightness = 255
        self.colors = [0] * count
        self._np = _hw.NeoPixel(machine.Pin(gpio), count)
        _sched.add_cleanup(self._off)

    def _write(self):
        """Applies brightness and colour order and sends the data under the bus lock."""
        k = self.brightness
        for i, c in enumerate(self.colors):
            r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
            r, g, b = r * k // 255, g * k // 255, b * k // 255
            self._np[i] = (r, g, b) if self.mode == GRB else (g, r, b)
        _sched.bus_lock.acquire()
        try:
            self._np.write()
        finally:
            _sched.bus_lock.release()

    def _off(self):
        """Switches the strip off when the program stops."""
        self.colors = [0] * self.count
        self._write()

    def _fill(self, color):
        """Sets all pixels (not shown yet)."""
        self.colors = [int(color) & 0xFFFFFF] * self.count

    def show(self):
        """Sends the pixel data to the strip."""
        _trace.rec("np.show", self.edge, self.count, ",".join("%06x" % (self._scaled(c)) for c in self.colors))
        self._write()

    def _scaled(self, c):
        """Colour as 0xRRGGBB after the brightness (for the trace)."""
        k = self.brightness
        return (((c >> 16) & 255) * k // 255 << 16) | (((c >> 8) & 255) * k // 255 << 8) | ((c & 255) * k // 255)

    def show_color(self, rgb):
        """Shows one colour on the whole strip."""
        self._fill(rgb)
        self.show()

    def set_pixel_color(self, pixeloffset, rgb):
        """Sets one pixel (shown with show()); an index outside the strip is ignored."""
        pixeloffset = int(pixeloffset)
        if 0 <= pixeloffset < self.count:
            self.colors[pixeloffset] = int(rgb) & 0xFFFFFF

    def clear(self):
        """Sets all pixels to black (shown with show())."""
        self._fill(0)

    def set_brightness(self, brightness):
        """Sets the brightness 0..255 (applied by show())."""
        self.brightness = 0 if brightness < 0 else 255 if brightness > 255 else _round(brightness)

    def show_rainbow(self, start_hue, end_hue):
        """Shows a rainbow from start_hue to end_hue (degrees) along the strip."""
        self.colors = [_hue_to_rgb(start_hue + (end_hue - start_hue) * i / self.count) for i in range(self.count)]
        self.show()

    def show_gradient(self, from_color, to_color):
        """Shows a gradient from the first to the last pixel."""
        a, b = int(from_color), int(to_color)
        last = self.count - 1
        out = []
        for i in range(self.count):
            t = i / last if last else 0
            out.append(sum(_lerp((a >> s) & 255, (b >> s) & 255, t) << s for s in (16, 8, 0)))
        self.colors = out
        self.show()

    def shift(self, offset):
        """Moves the pixels towards the end (negative: towards the start), gaps become black."""
        offset = int(offset)
        n = self.count
        out = [0] * n
        for i in range(n):
            j = i + offset
            if 0 <= j < n:
                out[j] = self.colors[i]
        self.colors = out

    def rotate(self, offset):
        """Rotates the pixels around the strip."""
        offset = int(offset) % self.count
        self.colors = self.colors[-offset:] + self.colors[:-offset] if offset else self.colors


def create(pin, numleds, mode):
    """Creates a strip on an edge pin with 1..300 LEDs."""
    numleds = int(numleds)
    if numleds < 1 or numleds > MAX_PIXELS:
        raise ValueError("a NeoPixel strip has 1..%d LEDs" % MAX_PIXELS)
    return Strip(pin, numleds, int(mode))
