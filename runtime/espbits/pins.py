# pins.py - edge connector pin API (digital, analog, servo) and the pin safety rules.
#
# Pins are addressed by their edge connector number (P0..P20); the board file maps them to
# GPIOs (boards/<id>.py: EDGE). resolve() refuses pins that are not routed, input only,
# strapping pins (as outputs) and pins the board itself uses; claim() prevents two features
# (NeoPixel strip, servo, PWM, ...) from driving the same GPIO.

import machine
from espbits import _board, _sched, _trace

_claims = {}    # gpio -> owner string
_objs = {}      # gpio -> (kind, machine object) of the digital/analog/servo blocks

SERVO_MIN_US = 600
SERVO_US_PER_DEGREE = 10
SERVO_PERIOD_US = 20000


def resolve(edge, need):
    """Returns the GPIO of an edge pin for need "in" (digital input), "adc" or "out".

    Raises ValueError with a readable message when the pin may not be used that way.
    """
    cfg = _board.cfg()
    edge = int(edge)
    gpio = cfg.EDGE.get(edge)
    if gpio is None:
        raise ValueError("pin P%d is not connected on this board" % edge)
    reserved = cfg.RESERVED.get(gpio)
    if reserved is not None and not (need != "out" and reserved[1]):
        raise ValueError("pin P%d is used by the %s" % (edge, reserved[0]))
    if need == "out" and gpio in cfg.INPUT_ONLY:
        raise ValueError("pin P%d is input only and cannot be an output" % edge)
    if need == "out" and gpio in cfg.STRAPPING:
        raise ValueError("pin P%d is a boot strapping pin (GPIO%d) and is not used as an output" % (edge, gpio))
    if need == "adc" and gpio not in (32, 33, 34, 35, 36, 37, 38, 39):
        raise ValueError("pin P%d has no analog input that works with WiFi (ADC1)" % edge)
    return gpio


def claim(gpio, owner):
    """Reserves a GPIO for owner; raises ValueError when another owner has it."""
    have = _claims.get(gpio)
    if have is not None and have != owner:
        raise ValueError("GPIO%d is already used by %s" % (gpio, have))
    _claims[gpio] = owner


def release(gpio, owner):
    """Gives a claimed GPIO back."""
    if _claims.get(gpio) == owner:
        del _claims[gpio]


def _get(gpio, kind, make):
    """Returns the machine object of the pin for kind, recreating it when the use changes."""
    entry = _objs.get(gpio)
    if entry is not None and entry[0] == kind:
        return entry[1]
    if entry is not None and hasattr(entry[1], "deinit"):
        entry[1].deinit()
    obj = make()
    _objs[gpio] = (kind, obj)
    return obj


def digital_write_pin(name, value):
    """Sets a pin high (1) or low (0)."""
    gpio = resolve(name, "out")
    claim(gpio, "pins")
    value = 1 if value else 0
    _trace.rec("pin.write", int(name), value)
    _get(gpio, "out", lambda: machine.Pin(gpio, machine.Pin.OUT)).value(value)


def digital_read_pin(name):
    """Reads a pin: 1 when high, 0 when low."""
    gpio = resolve(name, "in")
    claim(gpio, "pins")
    entry = _objs.get(gpio)
    if entry is not None and entry[0] == "out":
        return 1 if entry[1].value() else 0     # an output pin reads back what it drives
    pin = _get(gpio, "in", lambda: machine.Pin(gpio, machine.Pin.IN))
    return 1 if pin.value() else 0


def analog_read_pin(name):
    """Reads the voltage as 0..1023."""
    gpio = resolve(name, "adc")
    claim(gpio, "pins")

    def make():
        adc = machine.ADC(machine.Pin(gpio))
        try:
            adc.atten(machine.ADC.ATTN_11DB)   # full 0..3.3 V range
        except AttributeError:
            pass
        return adc
    return _get(gpio, "adc", make).read_u16() * 1023 // 65535


def _pwm(gpio, freq):
    """Returns the PWM object of a GPIO, created for freq (kind includes the frequency)."""
    return _get(gpio, "pwm%d" % freq, lambda: machine.PWM(machine.Pin(gpio), freq=freq, duty_u16=0))


def analog_write_pin(name, value):
    """Outputs PWM with a duty of 0..1023 (1 kHz)."""
    gpio = resolve(name, "out")
    claim(gpio, "pins")
    value = 0 if value < 0 else 1023 if value > 1023 else int(value)
    _trace.rec("pin.pwm", int(name), value)
    _pwm(gpio, 1000).duty_u16(value * 65535 // 1023)


def servo_write_pin(name, value):
    """Moves a hobby servo: 50 Hz, pulse 600 us + 10 us per degree."""
    gpio = resolve(name, "out")
    claim(gpio, "pins")
    angle = 0 if value < 0 else 180 if value > 180 else value
    _trace.rec("pin.servo", int(name), int(angle))
    pulse = SERVO_MIN_US + SERVO_US_PER_DEGREE * angle
    _pwm(gpio, 50).duty_u16(int(pulse * 65535 // SERVO_PERIOD_US))


def _off():
    """Stops PWM outputs and drives output pins low when the program ends."""
    for gpio, (kind, obj) in list(_objs.items()):
        if kind.startswith("pwm"):
            obj.duty_u16(0)
        elif kind == "out":
            obj.value(0)


_sched.add_cleanup(_off)
