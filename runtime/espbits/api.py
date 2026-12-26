# api.py - the single import of generated programs: `from espbits.api import *`.
#
# It provides the namespaces under the names PXT's Python view uses (basic, input, music,
# led, oled, control, serial, console), the enum classes (member names are the TypeScript
# names in UPPER_SNAKE_CASE, values equal the TypeScript enum values), the `Math` object
# with PXT's function names, a JavaScript-compatible str() and the annotation aliases
# that PXT writes into function signatures (number, string, boolean).

import math
import random
import sys

from espbits import _board, _fmt, _sched
from espbits import basic, input, music, led, oled, control, serial, console

_builtin_str = str

# annotation aliases: PXT writes "def f(a: number)"; MicroPython ignores annotations,
# CPython (tests) evaluates them
number = float
string = _builtin_str
boolean = bool


def str(value):
    """JavaScript-like text conversion: 5.0 -> "5", True -> "true"."""
    if isinstance(value, (bool, int, float)):
        return _fmt.num(value)
    return _builtin_str(value)


def convertToText(value):
    """PXT's convertToText helper."""
    return str(value)


def use_board(name):
    """Selects the board pin table (first line of every generated program)."""
    _board.use(name)


def randint(low, high):
    """PXT's randint(min, max): inclusive on both ends."""
    return random.randint(low, high)


def parse_float(text):
    """JavaScript parseFloat: leading number or NaN."""
    try:
        return float(text)
    except ValueError:
        return float("nan")


def is_na_n(value):
    """JavaScript isNaN."""
    return value != value


class Math:
    """PXT's Math namespace (names as produced by the Python view)."""

    PI = math.pi
    E = math.e
    LN2 = math.log(2)
    LN10 = math.log(10)
    LOG2E = 1 / math.log(2)
    LOG10E = 1 / math.log(10)
    SQRT1_2 = math.sqrt(0.5)
    SQRT2 = math.sqrt(2)

    @staticmethod
    def round(x):
        """JavaScript rounding: halves go up."""
        return math.floor(x + 0.5)

    @staticmethod
    def round_with_precision(x, digits):
        """Rounds to a number of decimal digits (halves up)."""
        f = 10 ** digits
        return math.floor(x * f + 0.5) / f

    @staticmethod
    def floor(x):
        return math.floor(x)

    @staticmethod
    def ceil(x):
        return math.ceil(x)

    @staticmethod
    def sqrt(x):
        return math.sqrt(x)

    @staticmethod
    def pow(x, y):
        return x ** y

    @staticmethod
    def exp(x):
        return math.exp(x)

    @staticmethod
    def log(x):
        return math.log(x)

    @staticmethod
    def sin(x):
        return math.sin(x)

    @staticmethod
    def cos(x):
        return math.cos(x)

    @staticmethod
    def tan(x):
        return math.tan(x)

    @staticmethod
    def asin(x):
        return math.asin(x)

    @staticmethod
    def acos(x):
        return math.acos(x)

    @staticmethod
    def atan(x):
        return math.atan(x)

    @staticmethod
    def atan2(y, x):
        return math.atan2(y, x)

    @staticmethod
    def random():
        return random.random()

    @staticmethod
    def random_range(low, high):
        """Random integer in [low, high] like PXT's Math.randomRange."""
        return random.randint(int(low), int(high))

    @staticmethod
    def sign(x):
        return 1 if x > 0 else -1 if x < 0 else 0

    @staticmethod
    def constrain(value, low, high):
        return low if value < low else high if value > high else value

    clamp = constrain

    @staticmethod
    def map(value, from_low, from_high, to_low, to_high):
        """Re-maps a value from one range to another."""
        return (value - from_low) * (to_high - to_low) / (from_high - from_low) + to_low

    @staticmethod
    def idiv(a, b):
        """Integer division truncating towards zero."""
        return int(a / b)

    @staticmethod
    def imul(a, b):
        return int(a) * int(b)


class Button:
    A = 1
    B = 2
    AB = 3


class TouchPad:
    P = 0
    Y = 1
    T = 2
    H = 3
    O = 4
    N = 5


class Gesture:
    SHAKE = 1
    TILT_LEFT = 2
    TILT_RIGHT = 3
    LOGO_UP = 4
    LOGO_DOWN = 5


class Dimension:
    X = 0
    Y = 1
    Z = 2


class Rotation:
    PITCH = 0
    ROLL = 1


class Note:
    C = 262
    D = 294
    E = 330
    F = 349
    G = 392
    A = 440
    B = 494
    HIGH_C = 523


class BeatFraction:
    WHOLE = 1
    HALF = 2
    QUARTER = 4
    EIGHTH = 8


class Melodies:
    DADADUM = 0
    ODE = 1
    POWER_UP = 2
    POWER_DOWN = 3


class Colors:
    RED = 0xFF0000
    ORANGE = 0xFFA500
    YELLOW = 0xFFFF00
    GREEN = 0x00FF00
    BLUE = 0x0000FF
    INDIGO = 0x4B0082
    VIOLET = 0x8A2BE2
    PURPLE = 0xFF00FF
    WHITE = 0xFFFFFF
    BLACK = 0x000000
