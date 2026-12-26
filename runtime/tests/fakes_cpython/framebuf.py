# framebuf.py - pure Python stand-in for MicroPython's framebuf (CPython runs only).
#
# Implements MONO_VLSB with the primitives the runtime uses. Text uses the same petme128
# 8x8 font data as the simulator, loaded from sim/font.ts, so output bytes are comparable.
# Under the real MicroPython unix port the genuine framebuf module is used instead.

import os
import re

MONO_VLSB = 0


def _load_font():
    path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "sim", "font.ts")
    src = open(path).read()
    rows = re.findall(r"\[((?:0x[0-9A-F]{2}(?:, )?){8})\]", src)
    return [[int(x, 16) for x in r.split(", ")] for r in rows]


_FONT = _load_font()


class FrameBuffer:
    def __init__(self, buf, w, h, fmt):
        self.buf = buf
        self.w = w
        self.h = h

    def pixel(self, x, y, c=None):
        if not (0 <= x < self.w and 0 <= y < self.h):
            return None
        i = (y >> 3) * self.w + x
        if c is None:
            return (self.buf[i] >> (y & 7)) & 1
        if c:
            self.buf[i] |= 1 << (y & 7)
        else:
            self.buf[i] &= ~(1 << (y & 7))

    def fill(self, c):
        for i in range(len(self.buf)):
            self.buf[i] = 0xFF if c else 0

    def fill_rect(self, x, y, w, h, c):
        for j in range(h):
            for i in range(w):
                self.pixel(x + i, y + j, c)

    def rect(self, x, y, w, h, c):
        for i in range(w):
            self.pixel(x + i, y, c)
            self.pixel(x + i, y + h - 1, c)
        for j in range(h):
            self.pixel(x, y + j, c)
            self.pixel(x + w - 1, y + j, c)

    def line(self, x0, y0, x1, y1, c):
        dx, dy = abs(x1 - x0), abs(y1 - y0)
        sx = 1 if x0 < x1 else -1
        sy = 1 if y0 < y1 else -1
        err = dx - dy
        while True:
            self.pixel(x0, y0, c)
            if x0 == x1 and y0 == y1:
                break
            e2 = 2 * err
            if e2 > -dy:
                err -= dy
                x0 += sx
            if e2 < dx:
                err += dx
                y0 += sy

    def text(self, s, x, y, c=1):
        for n, ch in enumerate(s):
            code = ord(ch)
            glyph = _FONT[(code if 32 <= code < 128 else 63) - 32]
            for col in range(8):
                for row in range(8):
                    if (glyph[col] >> row) & 1:
                        self.pixel(x + n * 8 + col, y + row, c)
