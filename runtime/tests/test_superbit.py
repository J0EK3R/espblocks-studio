# test_superbit.py - PCA9685 register writes and the motor/servo/stepper maths.
# The expected numbers are the test vectors of the Arduino port (workspace/esp32-SuperBit).
import support


def _setup():
    support.fresh()
    import machine
    from espbits import api, superbit, _sched
    return machine, api, superbit, _sched


def _regs(machine):
    """Replays the I2C log of the PCA9685 into {channel: (on, off)} (auto increment writes)."""
    ch = {}
    for entry in machine.I2C.log:
        if entry[0] != "w" or entry[1] != 0x40:
            continue
        data = entry[2]
        if data[0] >= 0x06 and data[0] < 0xFA and (len(data) - 1) % 4 == 0:
            first = (data[0] - 0x06) // 4
            for i in range((len(data) - 1) // 4):
                p = data[1 + 4 * i:5 + 4 * i]
                ch[first + i] = (p[0] | (p[1] << 8), p[2] | (p[3] << 8))
    return ch


def test_prescale_values():
    support.fresh()
    from espbits import pca9685
    assert pca9685.prescale_for(50) == 121
    assert pca9685.prescale_for(1600) == 3
    assert pca9685.prescale_for(24) == 253
    assert pca9685.prescale_for(23) == 0       # would need 264
    assert pca9685.prescale_for(2000) == 0


def test_start_up_register_sequence():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run(api.Motors.M1, 0)
    log = [(e[1], e[2]) for e in machine.I2C.log]
    assert log[0] == (0x00, b"\x06")                  # SWRST general call
    assert log[1] == (0x40, b"\x00\x10")              # MODE1 sleep
    assert log[2] == (0x40, bytes((0xFE, 121)))       # PRESCALE for 50 Hz
    assert log[3] == (0x40, b"\x00\x00")              # MODE1 awake
    assert log[4] == (0x40, b"\x00\xa1")              # restart | auto increment | all call
    assert log[5] == (0x40, bytes((0xFA, 0, 0, 0, 0x10)))   # ALL_LED full off
    _sched.stop()


def test_motor_direction_and_speed_maths():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run(api.Motors.M1, 255)             # M1 = channels 8/9, forward drives 9
    ch = _regs(machine)
    assert ch[9] == (0, 4080) and ch[8] == (0, 0x1000)
    superbit.motor_run(api.Motors.M1, -100)
    ch = _regs(machine)
    assert ch[8] == (0, 1600) and ch[9] == (0, 0x1000)
    superbit.motor_run(api.Motors.M3, 100)             # M3 = 12/13, forward drives the FIRST channel
    ch = _regs(machine)
    assert ch[12] == (0, 1600) and ch[13] == (0, 0x1000)
    superbit.motor_run(api.Motors.M4, 999)             # clamped to 255
    assert _regs(machine)[14] == (0, 4080)
    superbit.motor_stop(api.Motors.M4)
    assert _regs(machine)[14] == (0, 0x1000) and _regs(machine)[15] == (0, 0x1000)
    _sched.stop()


def test_motor_run_dual_and_stop_all():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run_dual(api.Motors.M1, 255, api.Motors.M2, -255)
    ch = _regs(machine)
    assert ch[9] == (0, 4080) and ch[10] == (0, 4080)
    machine.I2C.log[:] = []
    superbit.motor_stop_all()
    assert machine.I2C.log[0][2][0] == 0x06 + 4 * 8 and len(machine.I2C.log[0][2]) == 33
    _sched.stop()


def test_servo_golden_counts():
    machine, api, superbit, _sched = _setup()
    superbit.servo(api.Servos.S1, 0)
    superbit.servo(api.Servos.S2, 90)
    superbit.servo(api.Servos.S3, 180)
    superbit.servo(api.Servos.S4, 500)                  # clamped
    superbit.servo270(api.Servos.S5, 135)
    superbit.servo270(api.Servos.S6, 270)
    ch = _regs(machine)
    assert [ch[i][1] for i in range(6)] == [122, 307, 491, 491, 307, 491]
    assert ch[0][0] == 0
    _sched.stop()


def test_servo360_and_off():
    machine, api, superbit, _sched = _setup()
    superbit.servo360(api.Servos.S1, api.ServoDirection.STOP, 0)
    assert _regs(machine)[0][1] == 299                  # 1460 us
    superbit.servo360(api.Servos.S1, api.ServoDirection.FORWARD, 90)
    assert _regs(machine)[0][1] == 122                  # 90 - 90 = 0 degrees
    superbit.servo360(api.Servos.S1, api.ServoDirection.REVERSE, 90)
    assert _regs(machine)[0][1] == 491
    superbit.servo_off(api.Servos.S1)
    assert _regs(machine)[0] == (0, 0x1000)
    assert "S1..S8" in support.raises(ValueError, superbit.servo, 9, 90)
    _sched.stop()


def test_stepper_phase_tables_and_time():
    machine, api, superbit, _sched = _setup()
    import time
    t0 = time.ticks_ms()
    superbit.stepper_degree(api.Steppers.B1, 3.6)       # 3.6 deg = 102.4 ms -> 102
    elapsed = time.ticks_diff(time.ticks_ms(), t0)
    assert 95 <= elapsed < 250
    writes = [e[2] for e in machine.I2C.log if e[1] == 0x40 and e[2][0] == 0x06 + 4 * 8]
    start, stop = writes[-2], writes[-1]
    phases = [start[1 + 4 * i:5 + 4 * i] for i in range(4)]
    # forward table D, B, C, A as (on, off) little endian
    assert [(p[0] | p[1] << 8, p[2] | p[3] << 8) for p in phases] == [(3071, 1023), (1, 2047), (1023, 3071), (2047, 4095)]
    assert stop == bytes((0x06 + 32,)) + b"\x00\x00\x00\x10" * 4      # coils released
    _sched.stop()


def test_stepper_b2_is_mirrored_and_reverse_uses_other_table():
    machine, api, superbit, _sched = _setup()
    superbit.stepper_degree(api.Steppers.B2, 1)         # B2 forward = reverse table
    first = [e[2] for e in machine.I2C.log if e[1] == 0x40 and e[2][0] == 0x06 + 4 * 12][-2]
    assert (first[1] | first[2] << 8, first[3] | first[4] << 8) == (2047, 4095)    # phase A first
    superbit.stepper_degree(api.Steppers.B1, -1)        # B1 reverse = reverse table
    first = [e[2] for e in machine.I2C.log if e[1] == 0x40 and e[2][0] == 0x06 + 4 * 8][-2]
    assert (first[1] | first[2] << 8, first[3] | first[4] << 8) == (2047, 4095)
    _sched.stop()


def test_stepper_zero_degrees_and_dual():
    machine, api, superbit, _sched = _setup()
    superbit.stepper_degree(api.Steppers.B1, 0)
    assert machine.I2C.log == []                         # nothing written, chip not even started
    superbit.stepper_dual(1, 2)
    starts = [e[2][0] for e in machine.I2C.log if e[1] == 0x40 and len(e[2]) == 17]
    assert starts.count(0x06 + 4 * 8) == 2 and starts.count(0x06 + 4 * 12) == 2   # start + stop each
    _sched.stop()


def test_motor_on_running_stepper_channels_is_refused():
    machine, api, superbit, _sched = _setup()
    superbit._busy_steppers.add(1)
    assert "stepper B1" in support.raises(ValueError, superbit.motor_run, api.Motors.M1, 50)
    superbit.motor_run(api.Motors.M3, 50)                # M3/M4 belong to B2: free
    _sched.stop()


def test_ultrasonic_distance_and_pin_rules():
    machine, api, superbit, _sched = _setup()
    machine.pulse_us[0] = 1160
    assert superbit.ultrasonic(api.SensorPorts.P1P2) == 20     # 1160 / 58
    machine.pulse_us[0] = -2
    assert superbit.ultrasonic(api.SensorPorts.P1P2) == -1
    assert "light sensor" in support.raises(ValueError, superbit.ultrasonic, api.SensorPorts.P4P6)
    assert "microphone" in support.raises(ValueError, superbit.ultrasonic, api.SensorPorts.P10P9)
    assert "LEDs" in support.raises(ValueError, superbit.ultrasonic, api.SensorPorts.P7P8)
    _sched.stop()


def test_program_stop_switches_all_outputs_off():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run(api.Motors.M1, 100)
    machine.I2C.log[:] = []
    _sched.stop()
    assert machine.I2C.log[-1][2] == bytes((0xFA, 0, 0, 0, 0x10))
