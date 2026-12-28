# motors.py - moves ONE servo and ONE DC motor of the Super:bit step by step and prints a `@step <name> <ticks_ms>` marker
# when each step begins, so that the host can match camera frames to the steps. Placeholders (filled in by the case):
# __BOARD_ID__, __MOTOR__ (1..4), __SERVO__ (1..8). Whatever happens, ALL 16 PCA9685 channels end at (0, 0) by raw I2C writes.
import time
from espbits import _board
_board.use("__BOARD_ID__")
from espbits import superbit, _sched
import machine
# mpremote interrupts the user program that main.py started (Ctrl-C), which leaves the runtime's stop flag set;
# every later _sched.pause() (e.g. inside the PCA9685 start) would then raise Stopped. Clear it like a program start does.
_sched.reset()

MOTOR, SERVO = __MOTOR__, __SERVO__


def mark(name):
    """Announces the start of a step (flushes through the console right away)."""
    print("@step", name, time.ticks_ms())


def hold(seconds):
    """Waits while the step runs."""
    time.sleep_ms(int(seconds * 1000))


def raw_zero_all():
    """Writes (on = 0, off = 0) to all 16 channels with plain I2C, without the runtime and without bit 12.

    The board's PCA9685 is a clone on which the datasheet full-off bit drives the output ON (hardware finding 2026-12-28).
    """
    cfg = _board.cfg()
    i2c = machine.I2C(0, scl=machine.Pin(cfg.I2C_SCL), sda=machine.Pin(cfg.I2C_SDA), freq=400000)
    for ch in range(16):
        i2c.writeto(cfg.SUPERBIT_ADDR, bytes((0x06 + 4 * ch, 0, 0, 0, 0)))


try:
    for angle in (90, 0, 180, 90):
        mark("servo %d" % angle)
        superbit.servo(SERVO, angle)
        hold(6)
    mark("motor +100")
    superbit.motor_run(MOTOR, 100)
    hold(7)
    mark("motor stop")
    superbit.motor_stop(MOTOR)
    hold(6)
    mark("motor -100")
    superbit.motor_run(MOTOR, -100)
    hold(7)
    mark("motor stop")
    superbit.motor_stop(MOTOR)
    hold(6)
    mark("done")
finally:
    try:
        superbit.motor_stop_all()       # the runtime's own stop first ...
    finally:
        raw_zero_all()                  # ... and the raw zeroing in any case
        print("@zeroed", time.ticks_ms())
