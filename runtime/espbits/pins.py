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
    if need == "out" and gpio in cfg.STRAPPING and gpio not in getattr(cfg, "STRAPPING_OUT_OK", ()):
        raise ValueError("pin P%d is a boot strapping pin (GPIO%d) and is not used as an output" % (edge, gpio))
    if need == "adc" and gpio not in cfg.ADC_PINS:
        if gpio in getattr(cfg, "ADC2_PINS", ()):
            # ADC2 shares the radio: fine until WiFi is switched on
            if _wifi_active():
                raise ValueError(_ADC2_TEXT % (edge, gpio))
        else:
            raise ValueError("pin P%d has no analog input that works with WiFi (ADC1)" % edge)
    return gpio


_ADC2_TEXT = "pin P%d (GPIO%d) is on ADC2, which does not work while WiFi is on; use an ADC1 pin or stop WiFi (it is also on while radio or WiFi upload is enabled on this board)"


def _wifi_active():
    """True while the WiFi station interface is switched on.

    ADC2 stops working as soon as the WiFi driver runs, connected or not, and `wifi.disconnect()` leaves the interface on.
    ESP-NOW (radio upload, Radio blocks) needs the station interface too, so it counts as well. The simulator mirrors
    this with `state.wifiStarted` (sim/ext.ts, sim/radio.ts).
    """
    try:
        import network
        return bool(network.WLAN(network.STA_IF).active())
    except (ImportError, OSError, AttributeError):
        return False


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
    adc = _get(gpio, "adc", make)
    try:
        return adc.read_u16() * 1023 // 65535
    except OSError:
        if gpio not in getattr(_board.cfg(), "ADC2_PINS", ()):
            raise       # an unrelated error on an ADC1 pin or a board without the ADC2 rule keeps its own message
        # WiFi was started after the pin had been created: ADC2 reads fail from then on
        raise ValueError(_ADC2_TEXT % (int(name), gpio))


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
