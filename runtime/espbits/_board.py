# _board.py - selects the board pin table and creates shared hardware lazily.
#
# Hardware objects (I2C bus, ...) are created on first use so that programs which never
# touch the OLED do not pay RAM or time for it.

import machine

_name = "iotbit"
_cfg = None
_i2c = None


def use(name):
    """Selects the board by id (called by the generated program header)."""
    global _name, _cfg, _i2c
    _name = name
    _cfg = None
    _i2c = None
    cfg()   # import the pin table now, in the main thread (imports are not thread safe)


def cfg():
    """Returns the pin table module of the selected board."""
    global _cfg
    if _cfg is None:
        _cfg = __import__("espbits.boards." + _name, None, None, ("x",))
    return _cfg


def i2c():
    """Returns the shared I2C bus."""
    global _i2c
    if _i2c is None:
        c = cfg()
        _i2c = machine.I2C(c.I2C_ID, sda=machine.Pin(c.I2C_SDA), scl=machine.Pin(c.I2C_SCL), freq=c.I2C_FREQ)
    return _i2c


def need(capability, what):
    """Raises a readable ValueError when the board lacks a part (capability is a pin table attribute)."""
    c = cfg()
    if not getattr(c, capability):
        raise ValueError("no %s on the %s" % (what, c.TITLE))


def matrix_perm(c):
    """Returns the physical pixel position of every logical LED index of the board's matrix, or None for the
    identity mapping (boards without MATRIX_ORDER).

    The logical index is y * cols + x everywhere (blocks, trace, simulator); the wiring order of the strip is
    the board constants MATRIX_ORDER ("rows", "rows-snake", "cols", "cols-snake"), MATRIX_FLIP_X and
    MATRIX_FLIP_Y. The flips mirror the logical position before the order is applied.
    """
    order = getattr(c, "MATRIX_ORDER", None)
    if order is None:
        return None
    cols, rows = c.MATRIX
    perm = []
    for y in range(rows):
        for x in range(cols):
            px = cols - 1 - x if c.MATRIX_FLIP_X else x
            py = rows - 1 - y if c.MATRIX_FLIP_Y else y
            if order == "rows":
                perm.append(py * cols + px)
            elif order == "rows-snake":
                perm.append(py * cols + (px if py % 2 == 0 else cols - 1 - px))
            elif order == "cols":
                perm.append(px * rows + py)
            elif order == "cols-snake":
                perm.append(px * rows + (py if px % 2 == 0 else rows - 1 - py))
            else:
                raise ValueError("unknown MATRIX_ORDER " + str(order))
    return perm
