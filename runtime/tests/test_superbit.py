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


def _writes(machine, channel):
    """All (on, off) pairs written to one channel, in order."""
    out = []
    for e in machine.I2C.log:
        if e[1] == 0x40 and e[2][0] == 0x06 + 4 * channel and len(e[2]) == 5:
            d = e[2]
            out.append((d[1] | d[2] << 8, d[3] | d[4] << 8))
    return out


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
    assert log[5] == (0x40, bytes((0x06, 0, 0, 0, 0)))       # channel 0 off = (0, 0), first of 16 single writes
    assert len(log) == 5 + 16 + 2                      # 16 channel writes, then the two M1 channels of motor_run
    _sched.stop()


def test_motor_direction_and_speed_maths():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run(api.Motors.M1, 255)             # M1 = channels 8/9, forward drives 9
    ch = _regs(machine)
    assert ch[9] == (0, 4080) and ch[8] == (0, 0)
    superbit.motor_run(api.Motors.M1, -100)
    ch = _regs(machine)
    assert ch[8] == (0, 1600) and ch[9] == (0, 0)
    superbit.motor_run(api.Motors.M3, 100)             # M3 = 12/13, forward drives the FIRST channel
    ch = _regs(machine)
    assert ch[12] == (0, 1600) and ch[13] == (0, 0)
    superbit.motor_run(api.Motors.M4, 999)             # clamped to 255
    assert _regs(machine)[14] == (0, 4080)
    superbit.motor_stop(api.Motors.M4)
    assert _regs(machine)[14] == (0, 0) and _regs(machine)[15] == (0, 0)
    _sched.stop()


def test_motor_run_dual_and_stop_all():
    machine, api, superbit, _sched = _setup()
    superbit.motor_run_dual(api.Motors.M1, 255, api.Motors.M2, -255)
    ch = _regs(machine)
    assert ch[9] == (0, 4080) and ch[10] == (0, 4080)
    machine.I2C.log[:] = []
    superbit.motor_stop_all()
    firsts = [e[2][0] for e in machine.I2C.log]
    assert firsts == [0x06 + 4 * c for c in range(8, 16)]      # one 5 byte write per channel 8..15
    assert all(len(e[2]) == 5 and e[2][1:] == b"\x00\x00\x00\x00" for e in machine.I2C.log)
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
    assert _regs(machine)[0] == (0, 0)
    assert "S1..S8" in support.raises(ValueError, superbit.servo, 9, 90)
    _sched.stop()


def test_stepper_phase_tables_and_time():
    machine, api, superbit, _sched = _setup()
    import time
    t0 = time.ticks_ms()
    superbit.stepper_degree(api.Steppers.B1, 3.6)       # 3.6 deg = 102.4 ms -> 102
    elapsed = time.ticks_diff(time.ticks_ms(), t0)
    assert 95 <= elapsed < 250
    # forward table D, B, C, A on channels 8..11, then the coils are released with (0, 0)
    expected = [(3071, 1023), (1, 2047), (1023, 3071), (2047, 4095)]
    for i, pair in enumerate(expected):
        assert _writes(machine, 8 + i)[-2:] == [pair, (0, 0)]
    _sched.stop()


def test_stepper_b2_is_mirrored_and_reverse_uses_other_table():
    machine, api, superbit, _sched = _setup()
    superbit.stepper_degree(api.Steppers.B2, 1)         # B2 forward = reverse table
    assert _writes(machine, 12)[-2] == (2047, 4095)    # phase A first
    superbit.stepper_degree(api.Steppers.B1, -1)        # B1 reverse = reverse table
    assert _writes(machine, 8)[-2] == (2047, 4095)
    _sched.stop()


def test_stepper_zero_degrees_and_dual():
    machine, api, superbit, _sched = _setup()
    superbit.stepper_degree(api.Steppers.B1, 0)
    assert machine.I2C.log == []                         # nothing written, chip not even started
    superbit.stepper_dual(1, 2)
    for ch in (8, 12):                                   # start + stop of each stepper's first coil
        assert len(_writes(machine, ch)) == 3            # 0 from the chip start-up, start, stop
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
    for ch in range(16):                                # every channel gets its own (0, 0) write
        assert (0x40, bytes((0x06 + 4 * ch, 0, 0, 0, 0))) in [(e[1], e[2]) for e in machine.I2C.log]
    assert _regs(machine)[9] == (0, 0)                  # the motor that ran is off


def _assert_no_bit12(machine, since=0):
    """No PCA9685 channel write after index `since` may contain the full-on / full-off flag (bit 12 of ON_H / OFF_H)."""
    for e in machine.I2C.log[since:]:
        if e[1] == 0x40 and 0x06 <= e[2][0] < 0x46:     # channel registers (not MODE1 / PRESCALE)
            assert len(e[2]) == 5                       # one 5 byte transaction per channel
            assert not (e[2][2] & 0x10) and not (e[2][4] & 0x10), e[2]


def test_clone_chip_never_gets_the_bit12_flags():
    # regression 2026-12-28: on the user's Super:bit (PCA9685 clone) OFF_H = 0x10 drove the output fully ON
    machine, api, superbit, _sched = _setup()
    superbit.motor_run(api.Motors.M1, 255)
    superbit.motor_run(api.Motors.M1, -255)
    superbit.motor_stop(api.Motors.M1)
    superbit.motor_stop_all()
    superbit.servo(api.Servos.S1, 90)
    superbit.servo_off(api.Servos.S1)
    superbit.stepper_degree(api.Steppers.B1, 1)
    _assert_no_bit12(machine)
    assert _regs(machine)[8] == (0, 0) and _regs(machine)[9] == (0, 0)
    superbit.motor_run(api.Motors.M1, 100)
    machine.I2C.log[:] = []
    _sched.stop()                                       # cleanup of the program end
    _assert_no_bit12(machine)
    regs = _regs(machine)
    assert all(regs[c] == (0, 0) for c in range(8, 16))
