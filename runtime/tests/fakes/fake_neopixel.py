# fake_neopixel.py - fake NeoPixel: keeps the pixel tuples and counts write() calls.


class NeoPixel:
    instances = []

    def __init__(self, pin, n):
        self.pin = pin
        self.n = n
        self.px = [(0, 0, 0)] * n
        self.writes = 0
        NeoPixel.instances.append(self)

    def __setitem__(self, i, v):
        self.px[i] = tuple(v)

    def __getitem__(self, i):
        return self.px[i]

    def __len__(self):
        return self.n

    def write(self):
        self.writes += 1
