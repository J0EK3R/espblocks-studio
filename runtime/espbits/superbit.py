# superbit.py - Super:bit style expansion board: 4 DC motors (DRV8833), 8 servos and
# 2 steppers through a PCA9685 on the shared I2C bus (address 0x40).
#
# The maths is ported from our own Arduino port (workspace/esp32-SuperBit, MIT):
#   motor:   counts = speed * 16 (255 -> 4080); M1/M2 drive their second channel forward,
#            M3/M4 their first one (original rule "channel > 10")
#   servo:   pulse = 600 us + 10 us per degree, counts = int(pulse * 4096 / 20000)
#   stepper: four phase waves shifted by a quarter period, 10.24 s per turn, B2 mirrored
# Hardware is created on first use. Servo S1 and motor M1 were verified on a real board (2026-12-28); that board's
# PCA9685 is a clone, so off = (0, 0) and bit 12 (full on / off) is never written (see pca9685.py).

import machine
import time
from espbits import _board, _sched, _trace, pins
from espbits import pca9685

PWM_HZ = 50
PERIOD_US = 1000000 // PWM_HZ
MOTOR_FIRST_CHANNEL = 8
MS_PER_TURN = 10240                 # 2048 steps at 200 steps/s
MAX_STEPPER_DEGREES = 360000        # 1000 turns: far beyond any sensible use
STOP_DEG_360 = 86                    # "360" servo: stop point in servo degrees
CENTRE_360 = 90                     # ... but forward/reverse count from here
# Phase values (on, off) of the stepper waves, named like the original
PHASE_A = (2047, 4095)
PHASE_B = (1, 2047)
PHASE_C = (1023, 3071)
PHASE_D = (3071, 1023)
STEP_FORWARD = (PHASE_D, PHASE_B, PHASE_C, PHASE_A)
STEP_REVERSE = (PHASE_A, PHASE_C, PHASE_B, PHASE_D)
# Sensor ports: port number -> (first edge pin, second edge pin)
PORTS = {1: (4, 6), 2: (1, 2), 3: (0, 3), 4: (10, 9), 5: (7, 8), 6: (5, 11)}
ECHO_TIMEOUT_US = 29000             # 500 cm * 58 us/cm

_pca = None
_busy_steppers = set()              # stepper numbers that currently energise their channels


def _ensure():
    """Creates and starts the PCA9685 on first use (50 Hz, everything off)."""
    global _pca
    if _pca is None:
        with _sched.init_lock:
            if _pca is None:
                chip = pca9685.PCA9685(_board.i2c(), _board.cfg().SUPERBIT_ADDR)
                chip.begin(PWM_HZ)
                _sched.add_cleanup(_off)
                _pca = chip     # published last: other threads see a started chip
    return _pca


def _off():
    """Switches every output off when the program stops."""
    if _pca is not None:
        _pca.all_off()


def _clamp(v, lo, hi):
    """Limits v to lo..hi."""
    return lo if v < lo else hi if v > hi else v


def _check_free(first, count):
    """Raises when a running stepper owns channels of the range [first, first + count)."""
    for n in _busy_steppers:
        lo = MOTOR_FIRST_CHANNEL + 4 * (n - 1)
        if first < lo + 4 and first + count > lo:
            raise ValueError("motor channels are in use by stepper B%d" % n)


def _write(first, values):
    """Writes channel values after the ownership check."""
    _check_free(first, len(values))
    _ensure().write_channels(first, values)


def _drive(motor, counts):
    """Drives motor 1..4 with signed counts (-4095..4095); 0 coasts."""
    if motor < 1 or motor > 4:
        raise ValueError("motor must be M1..M4")
    first = MOTOR_FIRST_CHANNEL + 2 * (motor - 1)
    first_is_forward = first > 10
    drive_first = (counts >= 0) == first_is_forward
    pair = [pca9685.OFF, pca9685.OFF]
    pair[0 if drive_first else 1] = pca9685.duty(abs(counts))
    _write(first, pair)


def motor_run(motor, speed):
    """Runs a DC motor, speed -255..255."""
    motor = int(motor)
    speed = _clamp(int(speed), -255, 255)
    _trace.rec("sb.motor", motor, speed)
    _drive(motor, _clamp(speed * 16, -4095, 4095))


def motor_run_dual(motor1, speed1, motor2, speed2):
    """Runs two DC motors."""
    motor_run(motor1, speed1)
    motor_run(motor2, speed2)


def motor_stop(motor):
    """Stops one DC motor (coasts)."""
    motor_run(motor, 0)


def motor_stop_all():
    """Stops all DC motors (channels 8..15) and ends stepper moves."""
    _trace.rec("sb.motor_stop_all")
    _busy_steppers.clear()
    _ensure().write_channels(MOTOR_FIRST_CHANNEL, [pca9685.OFF] * 8)


def _servo_pulse(servo, pulse_us):
    """Writes a servo pulse (microseconds) to S1..S8 (channels 0..7)."""
    servo = int(servo)
    if servo < 1 or servo > 8:
        raise ValueError("servo must be S1..S8")
    _write(servo - 1, [pca9685.duty(int(pulse_us * 4096 // PERIOD_US))])


def _pulse_for(degrees):
    """Pulse in microseconds for a position on the 0..180 scale."""
    return 600 + 10 * degrees


def servo(servo, angle):
    """Moves a 180 degree servo."""
    angle = _clamp(angle, 0, 180)
    _trace.rec("sb.servo", int(servo), int(angle))
    _servo_pulse(servo, _pulse_for(angle))


def servo270(servo, angle):
    """Moves a 270 degree servo."""
    angle = _clamp(angle, 0, 270)
    _trace.rec("sb.servo", int(servo), int(angle))
    _servo_pulse(servo, _pulse_for(angle * 180 / 270))


def servo360(servo, direction, speed):
    """Spins a continuous servo: direction 1 forward, 2 reverse, 3 stop; speed 0..90."""
    speed = _clamp(speed, 0, 90)
    _trace.rec("sb.servo360", int(servo), int(direction), int(speed))
    if direction == 3:
        degrees = STOP_DEG_360
    elif direction == 1:
        degrees = CENTRE_360 - speed
    else:
        degrees = CENTRE_360 + speed
    _servo_pulse(servo, _pulse_for(degrees))


def servo_off(servo):
    """Stops the pulses of a servo."""
    _trace.rec("sb.servo_off", int(servo))
    servo = int(servo)
    if servo < 1 or servo > 8:
        raise ValueError("servo must be S1..S8")
    _write(servo - 1, [pca9685.OFF])


def _stepper_ms(degrees):
    """Duration of a move in milliseconds (at least 1)."""
    if degrees != degrees or abs(degrees) > MAX_STEPPER_DEGREES:
        raise ValueError("stepper angle out of range")
    ms = int(MS_PER_TURN * abs(degrees) / 360 + 0.5)
    return ms if ms > 0 else 1


def _stepper_start(stepper, degrees):
    """Energises the coils for the direction of `degrees` (B2 is mounted mirrored)."""
    stepper = int(stepper)
    if stepper < 1 or stepper > 2:
        raise ValueError("stepper must be B1 or B2")
    table_forward = (degrees > 0) != (stepper == 2)
    first = MOTOR_FIRST_CHANNEL + 4 * (stepper - 1)
    _check_free(first, 4)
    _ensure().write_channels(first, STEP_FORWARD if table_forward else STEP_REVERSE)
    _busy_steppers.add(stepper)


def _stepper_stop(stepper):
    """De-energises the coils of a stepper."""
    _busy_steppers.discard(stepper)
    _ensure().write_channels(MOTOR_FIRST_CHANNEL + 4 * (stepper - 1), [pca9685.OFF] * 4)


def stepper_degree(stepper, degrees):
    """Turns a stepper by an angle (negative = reverse) and waits until it is done."""
    if degrees == 0:
        return
    ms = _stepper_ms(degrees)
    _trace.rec("sb.stepper", int(stepper), degrees)
    _stepper_start(stepper, degrees)
    try:
        _sched.pause(ms)
    finally:
        _stepper_stop(int(stepper))     # also when the program is stopped meanwhile


def stepper_turn(stepper, turns):
    """Turns a stepper by a turn amount of the enum (the value is the angle)."""
    stepper_degree(stepper, turns)


def stepper_dual(degrees1, degrees2):
    """Turns both steppers at once; each stops after its own time."""
    moves = [(n, d, _stepper_ms(d)) for n, d in ((1, degrees1), (2, degrees2)) if d != 0]
    if not moves:
        return
    _trace.rec("sb.stepper_dual", degrees1, degrees2)
    started = []
    try:
        for n, d, ms in moves:
            _stepper_start(n, d)
            started.append(n)
        done = 0
        for n, d, ms in sorted(moves, key=lambda m: m[2]):
            _sched.pause(ms - done)
            done = ms
            _stepper_stop(n)
            started.remove(n)
    finally:
        for n in started:
            _stepper_stop(n)


def ultrasonic(port):
    """Distance in cm of an HC-SR04 style module on a sensor port, -1 without echo."""
    first, second = PORTS[int(port)]
    trig = pins.resolve(first, "out")
    echo = pins.resolve(second, "in")
    pins.claim(trig, "superbit")
    pins.claim(echo, "superbit")
    trig_pin = machine.Pin(trig, machine.Pin.OUT)
    echo_pin = machine.Pin(echo, machine.Pin.IN)
    trig_pin.value(0)
    time.sleep_us(2)
    trig_pin.value(1)
    time.sleep_us(10)
    trig_pin.value(0)
    us = machine.time_pulse_us(echo_pin, 1, ECHO_TIMEOUT_US)
    cm = us // 58 if us > 0 else -1     # integer division like the original
    _trace.rec("sb.ultrasonic", int(port), cm)
    return cm
