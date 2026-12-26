# imu.py - QMI8658C 6-axis IMU driver (accelerometer only is needed by the blocks).
#
# Register values follow the QMI8658C datasheet from memory of the vendor library and are
# UNVERIFIED on hardware (see docs/hardware-test.md): WHO_AM_I 0x00 = 0x05, CTRL1 0x02,
# CTRL2 0x03 (accel range/ODR), CTRL7 0x08 (enable), accel data from 0x35.

from espbits import _board, _sched

WHO_AM_I = 0x00
CTRL1 = 0x02
CTRL2 = 0x03
CTRL7 = 0x08
ACC_X_L = 0x35
# +-4 g -> 8192 LSB/g
LSB_PER_G = 8192

_ready = False
_ok = False


def _init():
    """Configures the sensor once; returns True when it answers."""
    global _ready, _ok
    if _ready:
        return _ok
    with _sched.init_lock:
        if not _ready:
            _ok = _probe()
            _ready = True
    return _ok


def _probe():
    """Talks to the sensor; returns True when it answers."""
    i2c = _board.i2c()
    addr = _board.cfg().IMU_ADDR
    _sched.bus_lock.acquire()
    try:
        if i2c.readfrom_mem(addr, WHO_AM_I, 1)[0] != 0x05:
            return False
        i2c.writeto_mem(addr, CTRL1, b"\x40")   # address auto increment
        i2c.writeto_mem(addr, CTRL2, b"\x16")   # +-4 g, 125 Hz
        i2c.writeto_mem(addr, CTRL7, b"\x01")   # accelerometer on
        return True
    except OSError:
        return False
    finally:
        _sched.bus_lock.release()


def read_mg():
    """Returns (x, y, z) acceleration in milli-g; (0, 0, 1000) when the IMU is missing."""
    if not _init():
        return (0, 0, 1000)
    i2c = _board.i2c()
    _sched.bus_lock.acquire()
    try:
        raw = i2c.readfrom_mem(_board.cfg().IMU_ADDR, ACC_X_L, 6)
    except OSError:
        return (0, 0, 1000)
    finally:
        _sched.bus_lock.release()
    out = []
    for i in range(3):
        v = raw[2 * i] | (raw[2 * i + 1] << 8)
        if v & 0x8000:
            v -= 0x10000
        out.append(v * 1000 // LSB_PER_G)
    return tuple(out)
