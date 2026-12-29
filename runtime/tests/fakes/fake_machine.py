# fake_machine.py - fake of MicroPython's `machine` module for the runtime tests.
#
# Everything the runtime touches is recorded or scripted so tests can assert on it:
#   Pin.levels   - dict gpio -> level read by Pin.value() (default 1 = not pressed)
#   I2C.log      - list of ("w", addr, bytes) writes; I2C.mem[(addr, reg)] scripted reads; I2C.present = scan() result
#   PWM.instances / ADC.values / TouchPad.values - recorded and scripted peripherals
# reset_all() restores the pristine state between tests.


class Pin:
    IN = 0
    OUT = 1
    PULL_UP = 2
    levels = {}

    modes = {}      # gpio -> last mode given to the constructor (Pin.IN / Pin.OUT)

    def __init__(self, num, mode=-1, pull=-1):
        self.num = num
        if mode != -1:
            Pin.modes[num] = mode

    def value(self, v=None):
        if v is not None:
            Pin.levels[self.num] = v
            return None
        return Pin.levels.get(self.num, 1)


class I2C:
    log = []
    mem = {}
    present = [0x3C]    # addresses reported by scan()

    def __init__(self, id, sda=None, scl=None, freq=400000):
        self.id = id
        self.sda = sda
        self.scl = scl
        self.freq = freq

    def scan(self):
        return list(I2C.present)

    readable_ram = False     # True = behaves like an SH1106: data written with control byte 0x40 can be read back (after a dummy byte)
    last_data = b""

    def writeto(self, addr, buf):
        I2C.log.append(("w", addr, bytes(buf)))
        if buf[:1] == b"\x40" and len(buf) > 1:
            I2C.last_data = bytes(buf[1:])

    def readfrom(self, addr, n):
        if not I2C.readable_ram:
            raise OSError(19)
        return (b"\x00" + I2C.last_data + bytes(n))[:n]

    def writeto_mem(self, addr, reg, buf):
        I2C.log.append(("m", addr, reg, bytes(buf)))

    def readfrom_mem(self, addr, reg, n):
        data = I2C.mem.get((addr, reg))
        if data is None:
            raise OSError(19)
        return bytes(data[:n])


class PWM:
    instances = []

    def __init__(self, pin, freq=0, duty_u16=0):
        self.pin = pin
        self.freq_hz = freq
        self.duty = duty_u16
        self.history = [(freq, duty_u16)]
        PWM.instances.append(self)

    def freq(self, f=None):
        if f is None:
            return self.freq_hz
        self.freq_hz = f
        self.history.append((f, self.duty))

    def duty_u16(self, d):
        self.duty = d
        self.history.append((self.freq_hz, d))

    def deinit(self):
        self.deinited = True


class ADC:
    ATTN_0DB = 0
    ATTN_11DB = 3
    values = {}

    def __init__(self, pin):
        self.pin = pin
        self.atten_value = None

    def atten(self, a):
        self.atten_value = a     # remembered so that tests can check the per-board attenuation

    def read_u16(self):
        return ADC.values.get(self.pin.num, 0)


class TouchPad:
    values = {}

    def __init__(self, pin):
        self.pin = pin

    def read(self):
        return TouchPad.values.get(self.pin.num, 500)


pulse_us = [1160]     # scripted result of time_pulse_us (negative = timeout)


def time_pulse_us(pin, level, timeout_us=1000000):
    """Fake pulse measurement: returns the scripted value."""
    return pulse_us[0]


_resets = []


def reset():
    _resets.append(1)


def reset_all():
    """Restores the pristine fake state (called by support.fresh())."""
    Pin.levels.clear()
    Pin.modes.clear()
    pulse_us[0] = 1160
    I2C.log[:] = []
    I2C.mem.clear()
    I2C.present[:] = [0x3C]
    I2C.readable_ram = False
    I2C.last_data = b""
    PWM.instances[:] = []
    ADC.values.clear()
    TouchPad.values.clear()
    del _resets[:]


def unique_id():
    """The chip's MAC as bytes (the MQTT upload transport derives the board id from it)."""
    return bytes.fromhex("a1b2c3d4e5f6")
