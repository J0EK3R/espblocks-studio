# test_input.py - buttons (debounce, A+B), touch pads, ADC sensors, IMU gestures.
import time
import support


def _setup():
    support.fresh()
    import machine
    from espbits import api, input, _sched
    return machine, api, input, _sched


def _pump_polls(input, n=6):
    for _ in range(n):
        input.poll()
        time.sleep_ms(6)


def test_button_press_fires_handler_after_debounce():
    machine, api, input, _sched = _setup()
    seen = []
    input.on_button_pressed(api.Button.A, lambda: seen.append("A"))
    machine.Pin.levels[0] = 0            # A pressed (active low)
    input.poll()                          # first sample: not stable yet
    assert not input.button_is_pressed(api.Button.A)
    _pump_polls(input)
    assert input.button_is_pressed(api.Button.A)
    assert support.wait_for(lambda: seen == ["A"])
    _sched.stop()


def test_a_plus_b_event_and_state():
    machine, api, input, _sched = _setup()
    seen = []
    input.on_button_pressed(api.Button.AB, lambda: seen.append("AB"))
    machine.Pin.levels[0] = 0
    machine.Pin.levels[2] = 0
    _pump_polls(input)
    assert input.button_is_pressed(api.Button.AB)
    assert support.wait_for(lambda: seen == ["AB"])
    _sched.stop()


def test_touch_pad_below_threshold_is_touched():
    machine, api, input, _sched = _setup()
    machine.TouchPad.values[27] = 500    # P idle
    seen = []
    input.on_pad_touched(api.TouchPad.P, lambda: seen.append("P"))
    machine.TouchPad.values[27] = 200    # touched: far below 70% of idle
    time.sleep_ms(25)
    input.poll()
    assert input.pad_is_touched(api.TouchPad.P)
    assert support.wait_for(lambda: seen == ["P"])
    _sched.stop()


def test_light_and_sound_scale_to_0_255():
    machine, api, input, _sched = _setup()
    machine.ADC.values[39] = 65535
    machine.ADC.values[36] = 0
    assert input.light_level() == 255
    assert input.sound_level() == 0
    machine.ADC.values[39] = 32768
    assert input.light_level() == 127


def _imu_regs(machine, x, y, z):
    machine.I2C.mem[(0x6B, 0x00)] = b"\x05"
    raw = b""
    for v in (x, y, z):
        v = v * 8192 // 1000
        raw += (v & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(0x6B, 0x35)] = raw


def test_acceleration_converts_to_milli_g_and_configures_imu():
    machine, api, input, _sched = _setup()
    _imu_regs(machine, 0, 0, -1000)             # raw Z points down: front up
    assert input.acceleration(api.Dimension.Z) == 1000
    _imu_regs(machine, -500, 250, 1000)         # raw chip axes; the iot:bit maps x = -rawY, y = rawX, z = -rawZ
    assert [input.acceleration(d) for d in (api.Dimension.X, api.Dimension.Y, api.Dimension.Z)] == [-250, -500, -1000]
    assert ("m", 0x6B, 0x08, b"\x01") in machine.I2C.log   # accelerometer enabled


def test_missing_imu_reports_flat_board():
    machine, api, input, _sched = _setup()
    assert input.acceleration(api.Dimension.Z) == 1000
    assert input.acceleration(api.Dimension.X) == 0


def test_shake_gesture_fires():
    machine, api, input, _sched = _setup()
    seen = []
    input.on_gesture(api.Gesture.SHAKE, lambda: seen.append("shake"))
    _imu_regs(machine, 3000, 0, 1000)    # > 2.5 g
    time.sleep_ms(25)
    input.poll()
    assert support.wait_for(lambda: seen == ["shake"])
    _sched.stop()


def test_light_sensor_attenuation_is_per_board():
    # regression 2026-12-28: the Fox:bit light sensor stays below 0.1 V where the ESP32 ADC is dead at 11 dB, so it is
    # read at 0 dB with a smaller full scale; the other boards keep 11 dB and the whole u16 range.
    machine, api, input, _sched = _setup()
    from espbits import _board
    _board.use("foxbit")
    cfg = _board.cfg()
    assert cfg.LIGHT_ATTEN == "0DB" and cfg.LIGHT_FULL_U16 == 3600
    machine.ADC.values[39] = 5                      # measured dark
    assert input.light_level() == 0
    assert input._adc[39].atten_value == machine.ADC.ATTN_0DB
    machine.ADC.values[39] = 3460                   # measured white
    assert 240 <= input.light_level() <= 255
    machine.ADC.values[39] = 60000                  # beyond full scale is clamped
    assert input.light_level() == 255
    for board in ("iotbit", "matrixbit", "webbitv2"):
        other = __import__("espbits.boards." + board, None, None, ("x",))
        assert other.LIGHT_ATTEN == "11DB" and other.LIGHT_FULL_U16 == 65535
