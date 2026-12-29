# input.py - "Input" blocks: buttons, touch pads, light/sound level, motion and gestures.
#
# Polling happens in the pump thread (_sched.pump): buttons every call with a two-sample
# debounce (10 ms), touch pads and IMU every 20 ms. Events are passed to _sched.fire().

import math
import time
import machine
from espbits import _board, _sched, imu

BTN_A = 1
BTN_B = 2
BTN_AB = 3
GEST_SHAKE = 1
GEST_TILT_LEFT = 2
GEST_TILT_RIGHT = 3
GEST_LOGO_UP = 4
GEST_LOGO_DOWN = 5

_pins = None            # button pins
_pad_objs = None        # TouchPad objects
_pad_base = None        # baseline reading per pad
_pad_cand = [0] * 6     # idle-side reading that is currently being confirmed as the new baseline
_pad_cnt = [0] * 6      # consecutive polls that agreed with it
_stable = {1: False, 2: False}   # debounced button state
_raw_prev = {1: False, 2: False}
_pad_state = [False] * 6
_gesture = 0
_last_slow = 0
_shake_until = 0
_adc = {}


def _ensure_buttons():
    """Creates the button pins on first use."""
    global _pins
    if _pins is None:
        with _sched.init_lock:
            if _pins is None:
                c = _board.cfg()
                pins = {1: machine.Pin(c.BUTTON_A, machine.Pin.IN, machine.Pin.PULL_UP),
                        2: machine.Pin(c.BUTTON_B, machine.Pin.IN, machine.Pin.PULL_UP)}
                _sched.add_poller(poll)
                _pins = pins
    return _pins


# Idle level of the touch pads (hardware finding 2026-12-29, Web-bit V2): the first reading after a power-up or deep sleep can be
# far off (20000 .. 4000000 instead of about 11000) because the touch unit has not settled; 30 ms later it is normal. The baseline
# is therefore taken from readings that agree with the previous ones (within 10 %), within BASE_TRIES * BASE_STEP_MS = 300 ms.
_sleep_ms = time.sleep_ms     # a module attribute so the tests can replace it (MicroPython modules are read-only)
BASE_TRIES = 12
BASE_STEP_MS = 25
# A baseline that is too far on the "touched" side (a finger rested on the pad at start, the first readings were garbage) is
# corrected by ONE rule: readings on the idle side of it that stay within 10 % of each other for FOLLOW_POLLS polls (20 ms each)
# become the new baseline. One odd sample never does; a touch (the other side) is never learned as idle.
FOLLOW_POLLS = 10


def _idle_levels(pads):
    """Reads all pads until two consecutive rounds agree (or the bound is reached) and returns the last round."""
    prev = [t.read() for t in pads]
    for _ in range(BASE_TRIES):
        _sleep_ms(BASE_STEP_MS)
        cur = [t.read() for t in pads]
        if all(abs(c - p) * 10 <= p for c, p in zip(cur, prev)):
            return cur
        prev = cur
    return cur


def _ensure_pads():
    """Creates the touch pads and records their idle level."""
    global _pad_objs, _pad_base
    if _pad_objs is None:
        with _sched.init_lock:
            if _pad_objs is None:
                pads = [machine.TouchPad(machine.Pin(p)) for p in _board.cfg().TOUCH_PINS]
                _pad_base = _idle_levels(pads)
                _pad_cnt[:] = [0] * 6
                _sched.add_poller(poll)
                _pad_objs = pads
    return _pad_objs


def _ensure_poll():
    """Registers poll() with the pump (idempotent); gestures need only the poller, no pins."""
    _board.need("IMU_CANDIDATES", "accelerometer")
    _sched.add_poller(poll)


def button_is_pressed(button):
    """True while the button (1=A, 2=B, 3=A+B) is held (debounced)."""
    _ensure_buttons()
    if button == BTN_AB:
        return _stable[1] and _stable[2]
    return _stable[button]


def on_button_pressed(button, handler):
    """Registers a handler for a button press."""
    _ensure_buttons()
    _sched.on(("btn", button), handler)


def on_pad_touched(pad, handler):
    """Registers a handler for a touch pad."""
    _ensure_pads()
    _sched.on(("pad", pad), handler)


def pad_is_touched(pad):
    """True while the pad is touched."""
    _ensure_pads()
    return _pad_state[pad]


def on_gesture(gesture, handler):
    """Registers a handler for a gesture and starts IMU polling."""
    _ensure_poll()
    _sched.on(("gesture", gesture), handler)


def _adc_level(pin, atten="11DB", full=65535):
    """Reads an ADC pin scaled to 0..255: u16 reading * 255 / `full`, clamped (full 65535 = //257 like before)."""
    if pin not in _adc:
        a = machine.ADC(machine.Pin(pin))
        try:
            a.atten(getattr(machine.ADC, "ATTN_" + atten))
        except AttributeError:
            pass
        _adc[pin] = a
    v = _adc[pin].read_u16() * 255 // full
    return 255 if v > 255 else v


def light_level():
    """Ambient light 0..255 (the average when the board has several light sensors).

    Attenuation and the full-scale reading come from the board table (LIGHT_ATTEN / LIGHT_FULL_U16): the Fox:bit
    sensor needs 0 dB to be readable at all (hardware finding 2026-12-28).
    """
    cfg = _board.cfg()
    pins = cfg.LIGHT_ADC
    if isinstance(pins, int):
        pins = (pins,)
    return sum(_adc_level(p, cfg.LIGHT_ATTEN, cfg.LIGHT_FULL_U16) for p in pins) // len(pins)


def sound_level():
    """Microphone level 0..255."""
    _board.need("HAS_SOUND", "microphone")
    return _adc_level(_board.cfg().SOUND_ADC)


def acceleration(dimension):
    """Acceleration along x(0)/y(1)/z(2) in milli-g."""
    return imu.read_mg()[dimension]


def rotation(kind):
    """Pitch (0) or roll (1) in degrees."""
    x, y, z = imu.read_mg()
    if kind == 0:
        return int(math.atan2(y, math.sqrt(x * x + z * z)) * 180 / math.pi)
    return int(math.atan2(x, z) * 180 / math.pi)


def _poll_buttons():
    """Debounces the two buttons and fires press events."""
    pressed_before = dict(_stable)
    for b in (1, 2):
        raw = _pins[b].value() == 0
        if raw == _raw_prev[b]:     # two equal samples in a row -> stable
            _stable[b] = raw
        _raw_prev[b] = raw
    for b in (1, 2):
        if _stable[b] and not pressed_before[b]:
            _sched.fire(("btn", b))
    if _stable[1] and _stable[2] and not (pressed_before[1] and pressed_before[2]):
        _sched.fire(("btn", BTN_AB))


def _follow_idle(i, v, base, rises):
    """Moves the baseline of pad i to a stable reading on the idle side (below it on the S2, above it on the ESP32)."""
    if not (v < base if rises else v > base):
        _pad_cnt[i] = 0                                   # at or beyond the baseline on the touch side: nothing to learn
        return
    if _pad_cnt[i] and abs(v - _pad_cand[i]) * 10 <= _pad_cand[i]:
        _pad_cnt[i] += 1
        if _pad_cnt[i] >= FOLLOW_POLLS:
            _pad_base[i] = v
            _pad_cnt[i] = 0
    else:
        _pad_cand[i] = v                                  # a new candidate: it has to repeat
        _pad_cnt[i] = 1


def _poll_pads():
    """Touch pads: touched when the reading moves 30% away from the idle level (down on the ESP32, up on the S2)."""
    rises = _board.cfg().TOUCH_RISES
    for i, t in enumerate(_pad_objs):
        v = t.read()
        base = _pad_base[i]
        touched = v > base * 13 // 10 if rises else v < base * 7 // 10
        _follow_idle(i, v, base, rises)
        if touched and not _pad_state[i]:
            _sched.fire(("pad", i))
        _pad_state[i] = touched


def _poll_gestures(now):
    """Detects shake and tilt gestures from the accelerometer."""
    global _gesture, _shake_until
    x, y, z = imu.read_mg()
    mag2 = x * x + y * y + z * z
    if mag2 > 2500 * 2500 and time.ticks_diff(now, _shake_until) > 0:
        _fire_gesture(GEST_SHAKE)
        _shake_until = time.ticks_add(now, 500)
        return
    g = 0
    if x < -500:
        g = GEST_TILT_LEFT
    elif x > 500:
        g = GEST_TILT_RIGHT
    elif y > 500:
        g = GEST_LOGO_UP
    elif y < -500:
        g = GEST_LOGO_DOWN
    if g != _gesture:
        _gesture = g
        if g:
            _fire_gesture(g)


def _fire_gesture(g):
    """Fires a gesture event."""
    _sched.fire(("gesture", g))


def poll():
    """Pump hook: polls everything that has been set up."""
    global _last_slow
    if _pins is not None:
        _poll_buttons()
    now = time.ticks_ms()
    if time.ticks_diff(now, _last_slow) >= 20:
        _last_slow = now
        if _pad_objs is not None:
            _poll_pads()
        if any(k[0] == "gesture" for k in _sched._handlers):
            _poll_gestures(now)
