# oled.py - 128x64 monochrome OLED (SSD1306 / SH1106) on the shared I2C bus.
#
# Drawing only modifies a framebuf frame buffer and sets a dirty flag; the pump polls
# flush_poll() (max 20 fps) so drawing blocks stay cheap and several threads can draw.

import framebuf
from espbits import _board, _sched, _trace, _fmt

_fb = None
_buf = None
_dev = None
_dirty = False
_last_flush = 0
_invert = False


class Display:
    """Low level driver: init sequence and page-wise transfer for both controllers."""

    def __init__(self, i2c, addr, width, height, controller):
        self.i2c = i2c
        self.addr = addr
        self.width = width
        self.pages = height // 8
        # SH1106 RAM is 132 columns wide, the visible area starts at column 2
        self.col_offset = 2 if controller == "sh1106" else 0
        self.controller = controller

    def command(self, *cmds):
        """Sends command bytes (control byte 0x00)."""
        self.i2c.writeto(self.addr, bytes((0x00,) + cmds))

    def init(self):
        """Runs the init sequence (page addressing for both controllers)."""
        if self.controller == "sh1106":
            seq = (0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0xAD, 0x8B, 0xA1, 0xC8,
                   0xDA, 0x12, 0x81, 0xCF, 0xD9, 0x22, 0xDB, 0x35, 0xA4, 0xA6, 0xAF)
        else:
            seq = (0xAE, 0x20, 0x02, 0x40, 0xA1, 0xC8, 0xA8, 0x3F, 0xD3, 0x00, 0xDA, 0x12,
                   0xD5, 0x80, 0xD9, 0xF1, 0xDB, 0x30, 0x81, 0xFF, 0xA4, 0xA6, 0x8D, 0x14, 0xAF)
        for c in seq:
            self.command(c)
        if self.controller == "sh1106":
            self.clear_ram()

    def clear_ram(self):
        """Zeroes the whole 132 column RAM of every page: the two columns left and right of the visible area (and anything
        the chip powered up with) must not hold random pixels (hardware finding 2026-12-29: a lit column at the edge)."""
        for page in range(self.pages):
            self.command(0xB0 | page, 0x00, 0x10)
            self.i2c.writeto(self.addr, b"\x40" + bytes(132))

    def invert(self, on):
        """Hardware colour inversion."""
        self.command(0xA7 if on else 0xA6)

    def show(self, buf):
        """Transfers the frame buffer page by page."""
        lo = self.col_offset & 0x0F
        hi = 0x10 | (self.col_offset >> 4)
        for page in range(self.pages):
            self.command(0xB0 | page, lo, hi)
            start = page * self.width
            self.i2c.writeto(self.addr, b"\x40" + bytes(buf[start:start + self.width]))


_PATTERN = b"\xa5\x5a\x3c"


def detect_controller(i2c, addr):
    """Tells an SH1106 from an SSD1306: the SH1106 can be READ over I2C (one dummy byte, then the RAM), the SSD1306 cannot.
    Writes three bytes into the first RAM columns (the init that follows clears them) and reads them back. Any doubt (no
    match, a failing read) gives "ssd1306", the behaviour before the detection existed."""
    try:
        i2c.writeto(addr, bytes((0x00, 0xAE, 0xB0, 0x02, 0x10)))                # display off, page 0, column 2
        i2c.writeto(addr, b"\x40" + _PATTERN)
        i2c.writeto(addr, bytes((0x00, 0xB0, 0x02, 0x10)))                      # back to column 2
        i2c.writeto(addr, b"\x40")                                               # data mode, then read
        got = i2c.readfrom(addr, 1 + len(_PATTERN))
        found = "sh1106" if bytes(got[1:]) == _PATTERN else "ssd1306"
    except (OSError, AttributeError):
        found = "ssd1306"
    try:
        # the probe bytes must not stay in visible RAM (the SSD1306 init does not clear it): zero them again
        i2c.writeto(addr, bytes((0x00, 0xB0, 0x02, 0x10)))
        i2c.writeto(addr, b"\x40" + bytes(len(_PATTERN)))
    except OSError:
        pass
    return found


def _probe(c):
    """Returns the I2C address of the OLED. Boards with OLED_PROBE try each address and return None when
    nothing answers (drawing then only changes the frame buffer); other boards use OLED_ADDR."""
    if not c.OLED_PROBE:
        return c.OLED_ADDR
    _sched.bus_lock.acquire()
    try:
        found = _board.i2c().scan()
    finally:
        _sched.bus_lock.release()
    for addr in c.OLED_PROBE:
        if addr in found:
            return addr
    print("espbits: no OLED answered at", ", ".join(hex(a) for a in c.OLED_PROBE), "- drawing is ignored")
    return None


def _ensure():
    """Creates frame buffer and device on first use; raises when the board has no OLED."""
    global _fb, _buf, _dev
    _board.need("HAS_OLED", "OLED")
    if _fb is None:
        with _sched.init_lock:
            if _fb is None:
                c = _board.cfg()
                _buf = bytearray(c.OLED_WIDTH * c.OLED_HEIGHT // 8)
                fb = framebuf.FrameBuffer(_buf, c.OLED_WIDTH, c.OLED_HEIGHT, framebuf.MONO_VLSB)
                addr = _probe(c)
                if addr is not None:
                    with _sched.bus_lock:
                        controller = c.OLED_CONTROLLER
                        if controller == "auto":
                            controller = detect_controller(_board.i2c(), addr)
                        _dev = Display(_board.i2c(), addr, c.OLED_WIDTH, c.OLED_HEIGHT, controller)
                        _dev.init()
                    _sched.add_poller(flush_poll)
                    _sched.add_cleanup(flush)
                _fb = fb    # published last: other threads test _fb without the lock
    return _fb


def flush():
    """Sends the frame buffer to the display if something changed."""
    global _dirty
    if not _dirty or _dev is None:
        return
    _dirty = False
    _sched.bus_lock.acquire()
    try:
        _dev.show(_buf)
    finally:
        _sched.bus_lock.release()


def flush_poll():
    """Pump hook: flush at most every 50 ms."""
    global _last_flush
    import time
    now = time.ticks_ms()
    if _dirty and time.ticks_diff(now, _last_flush) >= 50:
        _last_flush = now
        flush()


def _touch():
    global _dirty
    _dirty = True


def clear():
    """Clears the display."""
    fb = _ensure()
    _trace.rec("oled.clear")
    fb.fill(0)
    _touch()


def show_text(text, x, y):
    """Draws text with the built-in 8x8 font."""
    fb = _ensure()
    _trace.rec("oled.text", x, y, text)
    fb.text(text, int(x), int(y), 1)
    _touch()


def show_number(value, x, y):
    """Draws a number."""
    show_text(_fmt.num(value), x, y)


def draw_line(x1, y1, x2, y2):
    """Draws a line."""
    fb = _ensure()
    _trace.rec("oled.line", x1, y1, x2, y2)
    fb.line(int(x1), int(y1), int(x2), int(y2), 1)
    _touch()


def draw_rect(x, y, width, height, fill):
    """Draws a rectangle outline or a filled rectangle."""
    fb = _ensure()
    _trace.rec("oled.rect", x, y, width, height, bool(fill))
    if fill:
        fb.fill_rect(int(x), int(y), int(width), int(height), 1)
    else:
        fb.rect(int(x), int(y), int(width), int(height), 1)
    _touch()


def set_pixel(x, y, on):
    """Sets or clears one pixel."""
    fb = _ensure()
    _trace.rec("oled.pixel", x, y, bool(on))
    fb.pixel(int(x), int(y), 1 if on else 0)
    _touch()


def invert(on):
    """Inverts the whole display."""
    _ensure()
    _trace.rec("oled.invert", bool(on))
    if _dev is None:        # probed OLED is missing
        return
    _sched.bus_lock.acquire()
    try:
        _dev.invert(on)
    finally:
        _sched.bus_lock.release()
