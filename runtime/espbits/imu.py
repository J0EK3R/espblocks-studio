# imu.py - accelerometer drivers (QMI8658C and MSA300) with address probing.
#
# The board table lists candidates (driver, I2C address) in IMU_CANDIDATES; the first one that
# answers its identity register is used. Boards without any candidate raise a clear error, boards
# whose chip does not answer degrade to a flat board (0, 0, 1000 mg).
#
# Register values follow the datasheets from memory of the vendor libraries and are UNVERIFIED on
# hardware (see docs/hardware-test.md).
#   QMI8658C: WHO_AM_I 0x00 = 0x05, CTRL1 0x02, CTRL2 0x03 (range/ODR), CTRL7 0x08 (enable), data 0x35, 8192 LSB/g (+-4 g)
#   MSA300:   WHO_AM_I 0x01 = 0x13, range 0x0F, ODR 0x10, power 0x11, data 0x02 (14 bit left aligned), 2048 LSB/g (+-4 g)
#
# Chip axes -> our axes. The raw chip axes depend on how the chip is mounted, so a board table may set, per board,
#   IMU_AXES = (ix, iy, iz)   output axis i takes raw axis ix / iy / iz (a permutation of 0, 1, 2; default identity)
#   IMU_SIGN = (sx, sy, sz)   then each output axis is multiplied by +1 / -1 (default all +1)
# Our convention (micro:bit like): flat front up z = +1000, "logo up" y = +1000, tilt right x = +1000.
# Either value may also be a dict {driver: value}; then it only applies to that driver and the other drivers stay
# identity. A mounting is a fact of one chip on one PCB, so a board that probes several chips must use the dict form
# for the chip whose mounting it knows (e.g. the Matrix-bit maps only its QMI8658, not an MSA300 of unknown orientation).

from espbits import _board, _sched

FLAT = (0, 0, 1000)

_ready = False
_driver = None      # "qmi8658" / "msa300" / None
_addr = 0


def _init_qmi(i2c, addr):
    """Checks the QMI8658C identity and switches the accelerometer on; True when it answers."""
    if i2c.readfrom_mem(addr, 0x00, 1)[0] != 0x05:
        return False
    i2c.writeto_mem(addr, 0x02, b"\x40")   # address auto increment
    i2c.writeto_mem(addr, 0x03, b"\x16")   # +-4 g, 125 Hz
    i2c.writeto_mem(addr, 0x08, b"\x01")   # accelerometer on
    return True


def _init_msa(i2c, addr):
    """Checks the MSA300 identity and configures +-4 g, 14 bit, normal power; True when it answers."""
    if i2c.readfrom_mem(addr, 0x01, 1)[0] != 0x13:
        return False
    i2c.writeto_mem(addr, 0x0F, b"\x01")   # +-4 g, 14 bit
    i2c.writeto_mem(addr, 0x10, b"\x09")   # 125 Hz bandwidth
    i2c.writeto_mem(addr, 0x11, b"\x00")   # normal power mode
    return True


_INIT = {"qmi8658": _init_qmi, "msa300": _init_msa}


def _init():
    """Probes the candidates once; returns True when an accelerometer was found."""
    global _ready, _driver, _addr
    if _ready:
        return _driver is not None
    with _sched.init_lock:
        if not _ready:
            _probe()
            _ready = True
    return _driver is not None


def _probe():
    """Tries every candidate of the board under the bus lock and remembers the first that answers."""
    global _driver, _addr
    i2c = _board.i2c()
    _sched.bus_lock.acquire()
    try:
        for driver, addr in _board.cfg().IMU_CANDIDATES:
            try:
                if _INIT[driver](i2c, addr):
                    _driver, _addr = driver, addr
                    return
            except OSError:
                pass        # nothing at this address
    finally:
        _sched.bus_lock.release()


def _signed(lo, hi):
    """Joins two bytes into a signed 16 bit value."""
    v = lo | (hi << 8)
    return v - 0x10000 if v & 0x8000 else v


def _setting(name, driver, default):
    """Returns the board setting `name` for `driver`: a plain tuple applies to every driver, a dict only to its keys."""
    value = getattr(_board.cfg(), name, None)
    if isinstance(value, dict):
        value = value.get(driver)
    return default if value is None else value


def _orient(raw, driver):
    """Applies the board's axis permutation and then its axis signs to the raw (x, y, z) values."""
    axes = _setting("IMU_AXES", driver, (0, 1, 2))
    sign = _setting("IMU_SIGN", driver, (1, 1, 1))
    return tuple(raw[a] * s for a, s in zip(axes, sign))


def read_mg():
    """Returns (x, y, z) acceleration in milli-g; a flat board when the chip is missing."""
    _board.need("IMU_CANDIDATES", "accelerometer")
    if not _init():
        return FLAT
    i2c = _board.i2c()
    reg = 0x35 if _driver == "qmi8658" else 0x02
    _sched.bus_lock.acquire()
    try:
        raw = i2c.readfrom_mem(_addr, reg, 6)
    except OSError:
        return FLAT
    finally:
        _sched.bus_lock.release()
    out = []
    for i in range(3):
        v = _signed(raw[2 * i], raw[2 * i + 1])
        # MSA300 data is 14 bit left aligned: 2048 LSB/g after shifting, QMI8658C 8192 LSB/g
        out.append(v * 1000 // 8192 if _driver == "qmi8658" else (v >> 2) * 1000 // 2048)
    return _orient(out, _driver)       # board specific mounting of the chip
