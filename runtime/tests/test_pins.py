# test_pins.py - edge pin API: GPIO mapping, safety rules, claims, PWM and servo maths.
import support


def _setup():
    support.fresh()
    import machine
    from espbits import api, pins
    return machine, api, pins


def test_digital_write_and_read_use_the_board_pin_table():
    machine, api, pins = _setup()
    pins.digital_write_pin(api.DigitalPin.P8, 1)      # P8 = GPIO26
    assert machine.Pin.levels[26] == 1 and machine.Pin.modes[26] == machine.Pin.OUT
    machine.Pin.levels[25] = 0                        # P9 = GPIO25
    assert pins.digital_read_pin(api.DigitalPin.P9) == 0
    assert support.trace() == [["pin.write", 8, 1]]


def test_unsafe_pins_are_refused_with_a_clear_message():
    machine, api, pins = _setup()
    assert "not connected" in support.raises(ValueError, pins.digital_write_pin, 12, 1)
    assert "input only" in support.raises(ValueError, pins.digital_write_pin, 2, 1)       # GPIO35
    assert "strapping" in support.raises(ValueError, pins.digital_write_pin, 25, 1)       # P25 = GPIO12
    assert "buzzer" in support.raises(ValueError, pins.digital_write_pin, 6, 1)
    assert "I2C" in support.raises(ValueError, pins.digital_write_pin, 20, 1)
    assert "LEDs" in support.raises(ValueError, pins.digital_write_pin, 7, 1)


def test_buttons_and_sensors_can_be_read_but_not_driven():
    machine, api, pins = _setup()
    machine.Pin.levels[0] = 0
    assert pins.digital_read_pin(5) == 0              # P5 = button A
    assert "button A" in support.raises(ValueError, pins.digital_write_pin, 5, 1)
    assert pins.digital_read_pin(4) == 1              # P4 = light sensor GPIO39 (input only is fine to read)


def test_claim_blocks_a_second_owner():
    machine, api, pins = _setup()
    pins.claim(26, "neopixel")
    assert "neopixel" in support.raises(ValueError, pins.digital_write_pin, 8, 1)
    pins.release(26, "neopixel")
    pins.digital_write_pin(8, 1)


def test_analog_read_scales_to_1023_and_needs_adc1():
    machine, api, pins = _setup()
    machine.ADC.values[33] = 65535
    assert pins.analog_read_pin(api.AnalogPin.P0) == 1023
    machine.ADC.values[33] = 32768
    assert pins.analog_read_pin(0) == 511
    assert "ADC1" in support.raises(ValueError, pins.analog_read_pin, 8)   # GPIO26 is ADC2


def test_analog_write_and_servo_duty():
    machine, api, pins = _setup()
    pins.analog_write_pin(8, 512)
    pwm = machine.PWM.instances[-1]
    assert pwm.freq_hz == 1000 and pwm.duty == 512 * 65535 // 1023
    pins.servo_write_pin(8, 90)                      # 1500 us of 20000 us
    pwm = machine.PWM.instances[-1]
    assert pwm.freq_hz == 50 and pwm.duty == 1500 * 65535 // 20000
    pins.servo_write_pin(8, 400)                     # clamped to 180 degrees = 2400 us
    assert pwm.duty == 2400 * 65535 // 20000


def test_program_end_switches_outputs_off():
    machine, api, pins = _setup()
    from espbits import _sched
    pins.digital_write_pin(8, 1)
    pins.analog_write_pin(9, 800)
    _sched.stop()
    assert machine.Pin.levels[26] == 0
    assert machine.PWM.instances[-1].duty == 0
