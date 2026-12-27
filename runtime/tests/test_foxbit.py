# test_foxbit.py - the Keyestudio Fox:bit board: pixel order permutation, LED current limit, 7x5 matrix text,
# strapping / ADC2 pin rules, IMU address probing and axis signs, touch and button mapping.
# All hardware dependent numbers are UNVERIFIED constants of boards/foxbit.py (docs/pins-foxbit.md).
import time
import support


def _use(board="foxbit"):
    """Fresh runtime with the board selected; returns the machine fake."""
    support.fresh()
    import machine
    from espbits import _board
    _board.use(board)
    return machine


class _Cfg:
    """Minimal pin table for the permutation tests."""
    MATRIX = (7, 5)
    MATRIX_ORDER = "rows"
    MATRIX_FLIP_X = False
    MATRIX_FLIP_Y = False


def _perm(order, fx=False, fy=False):
    from espbits import _board
    c = _Cfg()
    c.MATRIX_ORDER, c.MATRIX_FLIP_X, c.MATRIX_FLIP_Y = order, fx, fy
    return _board.matrix_perm(c)


def test_every_pixel_order_is_a_bijection_of_the_35_pixels():
    _use()
    for order in ("rows", "rows-snake", "cols", "cols-snake"):
        for fx in (False, True):
            for fy in (False, True):
                assert sorted(_perm(order, fx, fy)) == list(range(35)), (order, fx, fy)


def test_pixel_orders_place_the_corner_pixels_as_documented():
    _use()
    rows = _perm("rows")
    assert rows == list(range(35))                        # firmware order is the identity
    assert _perm("rows", True) [0] == 6 and _perm("rows", False, True)[0] == 28
    snake = _perm("rows-snake")
    assert snake[6] == 6 and snake[7] == 13 and snake[13] == 7      # odd row runs right to left
    cols = _perm("cols")
    assert cols[1] == 5 and cols[7] == 1                  # logical (1, 0) is physical 5, logical (0, 1) physical 1
    cs = _perm("cols-snake")
    assert cs[0] == 0 and cs[7] == 1                      # column 0 runs top to bottom
    assert cs[1] == 9 and cs[8] == 8                      # column 1 runs bottom to top


def test_boards_without_matrix_order_keep_the_identity_mapping():
    for board in ("iotbit", "matrixbit", "webbitv2"):
        _use(board)
        from espbits import _board
        assert _board.matrix_perm(_board.cfg()) is None


def test_foxbit_table_is_complete_and_consistent():
    _use()
    from espbits import _board
    c = _board.cfg()
    assert c.MATRIX == (7, 5) and c.LED_COUNT == 35 and c.LED_PIN == 13 and c.HAS_OLED is False
    assert len(c.TOUCH_PINS) == 6 and len(set(c.TOUCH_PINS)) == 6
    assert len(set(c.EDGE.values())) == len(c.EDGE)
    assert 17 not in c.EDGE and 18 not in c.EDGE
    for gpio in c.STRAPPING_OUT_OK:
        assert gpio in c.STRAPPING
    for gpio in c.TOUCH_PINS[1:]:
        assert gpio not in c.RESERVED                      # the edge pads are free pins
    assert c.TOUCH_PINS[0] == 27 and c.EDGE[4] == 27       # logo pad = P4 = GPIO27
    for gpio in c.ADC2_PINS:
        assert gpio not in c.ADC_PINS
    assert sorted(c.EDGE.values()) == sorted(set(c.EDGE.values()))


def test_foxbit_matrix_pixels_follow_the_physical_order():
    _use()
    import neopixel
    from espbits import led
    led.plot_color(6, 0, 0xFFFFFF)
    np = neopixel.NeoPixel.instances[0]
    assert np.n == 35 and np.pin.num == 13
    assert np.px[6] == (40, 40, 40) and sum(1 for p in np.px if p != (0, 0, 0)) == 1
    led.unplot(6, 0)
    led.plot_color(6, 4, 0xFFFFFF)
    assert np.px[34] != (0, 0, 0)
    assert "outside the 7x5" in support.raises(ValueError, led.plot_color, 7, 0, 1)
    assert "outside the 7x5" in support.raises(ValueError, led.plot_color, 0, 5, 1)
    assert support.trace()[-1] == ["led.plot", 6, 4, 0xFFFFFF]       # trace keeps logical coordinates


def test_foxbit_physical_order_constants_change_only_the_strip_not_the_trace():
    _use()
    import neopixel
    from espbits import led, _board
    c = _board.cfg()
    c.MATRIX_ORDER, c.MATRIX_FLIP_X = "cols-snake", True
    led.plot_color(0, 0, 0xFF0000)                         # flipped: logical x 0 is column 6 = even column, top pixel 30
    np = neopixel.NeoPixel.instances[0]
    assert np.px[30][0] == 40
    assert sum(1 for p in np.px if p != (0, 0, 0)) == 1
    assert support.trace() == [["led.plot", 0, 0, 0xFF0000]]


def test_current_limit_scales_big_images_and_leaves_small_ones_alone():
    _use()
    import neopixel
    from espbits import led
    led.set_brightness(255)
    led.show_color(0xFFFFFF)                               # 35 x 3 x 255 = 26775 units, limit 6000
    np = neopixel.NeoPixel.instances[0]
    assert sum(sum(p) for p in np.px) <= 6000
    assert sum(sum(p) for p in np.px) > 5900               # scaled, not switched off
    assert len(set(np.px)) == 1                            # all pixels scaled alike
    led.show_color(0)
    led.set_brightness(40)
    led.plot_color(0, 0, 0xFF0000)
    assert np.px[0] == (40, 0, 0)                          # below the limit: untouched


def test_boards_without_a_current_limit_are_not_scaled():
    _use("webbitv2")
    import neopixel
    from espbits import led
    led.set_brightness(255)
    led.show_color(0xFFFFFF)
    assert all(p == (255, 255, 255) for p in neopixel.NeoPixel.instances[0].px)


def test_foxbit_text_is_seven_columns_wide_and_a_single_character_is_centred():
    _use()
    import neopixel
    from espbits import basic, led, matrix
    matrix.SCROLL_MS = 1
    seen = []
    real = led.set_frame
    led.set_frame = lambda colors: (seen.append(list(colors)), real(colors))[1]
    basic.show_string("HI")
    assert all(len(f) == 35 for f in seen)
    assert len(seen) == 2 * 6 + 7                           # columns + window width
    assert all(c == 0 for c in seen[-1])
    assert support.trace() == [["matrix.text", "HI"]]
    del seen[:]
    basic.show_string("I")                                  # one frame, glyph in columns 1..5
    assert len(seen) == 1
    lit_columns = sorted(set(i % 7 for i, c in enumerate(seen[0]) if c))
    assert lit_columns[0] >= 1 and lit_columns[-1] <= 5
    assert all(seen[0][y * 7] == 0 and seen[0][y * 7 + 6] == 0 for y in range(5))
    basic.clear_screen()
    assert all(p == (0, 0, 0) for p in neopixel.NeoPixel.instances[0].px)


def test_strapping_outputs_are_allowed_on_the_foxbit_only():
    _use()
    from espbits import pins
    assert [pins.resolve(p, "out") for p in (0, 6, 12, 16)] == [12, 2, 15, 5]
    for p, owner in ((5, "button A"), (11, "button B"), (4, "touch pad"), (3, "LED matrix")):
        assert owner in support.raises(ValueError, pins.resolve, p, "out")
    assert pins.resolve(5, "in") == 0 and pins.resolve(11, "in") == 4 and pins.resolve(4, "in") == 27
    assert "LED matrix" in support.raises(ValueError, pins.resolve, 3, "in")      # the data line is no input
    assert "not connected" in support.raises(ValueError, pins.resolve, 17, "adc")
    _use("iotbit")
    from espbits import pins
    assert "strapping" in support.raises(ValueError, pins.resolve, 25, "out")      # GPIO12 on the iot:bit
    assert "not connected" in support.raises(ValueError, pins.resolve, 12, "out")


def test_adc2_pins_work_without_wifi_and_report_a_clear_error_with_wifi():
    machine = _use()
    import network
    from espbits import pins
    assert pins.resolve(2, "adc") == 32                    # ADC1
    assert pins.resolve(1, "adc") == 14                    # ADC2, WiFi off
    machine.ADC.values[14] = 65535
    assert pins.analog_read_pin(1) == 1023
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    msg = support.raises(ValueError, pins.resolve, 1, "adc")
    assert "ADC2" in msg and "P1" in msg and "WiFi" in msg
    assert pins.resolve(2, "adc") == 32                    # ADC1 keeps working with WiFi
    assert "no analog input" in support.raises(ValueError, pins.resolve, 8, "adc")  # GPIO17: no ADC at all
    sta.active(False)
    _use("iotbit")
    from espbits import pins
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    assert "no analog input that works with WiFi" in support.raises(ValueError, pins.resolve, 5, "adc")  # old text


def test_adc2_read_error_after_wifi_start_becomes_a_value_error():
    machine = _use()
    from espbits import pins
    pins.analog_read_pin(1)                                # pin object created while WiFi is off

    def broken(self):
        raise OSError(263)
    real = machine.ADC.read_u16
    machine.ADC.read_u16 = broken
    try:
        assert "ADC2" in support.raises(ValueError, pins.analog_read_pin, 1)
    finally:
        machine.ADC.read_u16 = real                         # the fake class is shared by all tests


def test_unrelated_oserror_on_an_adc1_pin_keeps_its_own_message():
    machine = _use()
    from espbits import pins
    pins.analog_read_pin(2)                                # P2 = GPIO32, ADC1

    def broken(self):
        raise OSError(5)
    real = machine.ADC.read_u16
    machine.ADC.read_u16 = broken
    try:
        assert support.raises(OSError, pins.analog_read_pin, 2) is not None   # not turned into the ADC2 text
    finally:
        machine.ADC.read_u16 = real


def test_adc2_is_blocked_by_an_active_station_interface_also_without_a_connection():
    _use()
    import network
    from espbits import pins
    sta = network.WLAN(network.STA_IF)
    assert not sta.isconnected()
    sta.active(True)                                       # what ESP-NOW / Radio do (no connect)
    assert "ADC2" in support.raises(ValueError, pins.resolve, 1, "adc")
    sta.active(False)
    assert pins.resolve(1, "adc") == 14


def test_imu_is_found_at_0x6b_then_at_0x6a_and_degrades_to_flat():
    machine = _use()
    from espbits import input, api
    assert input.acceleration(api.Dimension.Z) == 1000     # nothing answers
    machine = _use()
    machine.I2C.mem[(0x6A, 0x00)] = b"\x05"
    machine.I2C.mem[(0x6A, 0x35)] = (0).to_bytes(2, "little") * 2 + (-8192 & 0xFFFF).to_bytes(2, "little")   # raw z = -1 g = flat, front up
    from espbits import input, api
    assert input.acceleration(api.Dimension.Z) == 1000
    assert [e for e in machine.I2C.log if e[0] == "m" and e[2] == 0x08] == [("m", 0x6A, 0x08, b"\x01")]
    machine = _use()
    machine.I2C.mem[(0x6B, 0x00)] = b"\x99"                # wrong WHO_AM_I falls through to 0x6A
    machine.I2C.mem[(0x6A, 0x00)] = b"\x05"
    machine.I2C.mem[(0x6A, 0x35)] = (-4096 & 0xFFFF).to_bytes(2, "little") + b"\x00\x00\x00\x00"
    from espbits import input, api
    assert input.acceleration(api.Dimension.X) == 500      # raw -0.5 g is tilted right, negated by IMU_SIGN


def test_imu_sign_is_applied_per_axis():
    machine = _use()
    from espbits import _board
    _board.cfg().IMU_SIGN = (1, -1, -1)                    # the board module is shared: restore it below
    machine.I2C.mem[(0x6B, 0x00)] = b"\x05"
    raw = b""
    for v in (1000, 500, 1000):
        raw += (v * 8192 // 1000 & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(0x6B, 0x35)] = raw
    from espbits import imu
    try:
        assert imu.read_mg() == (1000, -500, -1000)
    finally:
        _board.cfg().IMU_SIGN = (-1, -1, -1)


def _set_raw_qmi(machine, x, y, z):
    """Puts raw QMI8658 readings (mg of the sensor axes) into the fake I2C device at 0x6B."""
    machine.I2C.mem[(0x6B, 0x00)] = b"\x05"
    raw = b""
    for v in (x, y, z):
        raw += (v * 8192 // 1000 & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(0x6B, 0x35)] = raw


def test_foxbit_imu_orientation_from_raw_sensor_values():
    # Raw values as the QMI8658 reports them (+ on the axis pointing up) -> our convention and gestures.
    from espbits import imu
    cases = {
        "flat, front up": ((0, 0, -1000), (0, 0, 1000)),
        "upright, edge connector down": ((0, -1000, 0), (0, 1000, 0)),
        "tilted right": ((-1000, 0, 0), (1000, 0, 0)),
    }
    for name, (raw, expected) in cases.items():
        machine = _use()
        _set_raw_qmi(machine, *raw)
        assert imu.read_mg() == expected, name


def test_foxbit_gestures_follow_the_physical_orientation():
    # Upright (edge connector down) is "logo up"; the right edge down is "tilt right".
    for raw, gesture in (((0, -1000, 0), 4), ((-1000, 0, 0), 3), ((1000, 0, 0), 2), ((0, 1000, 0), 5)):   # LOGO_UP, TILT_RIGHT, TILT_LEFT, LOGO_DOWN
        machine = _use()
        from espbits import input, _sched      # imported after every _use(): it drops the modules
        _set_raw_qmi(machine, *raw)
        seen = []
        input.on_gesture(gesture, lambda: seen.append(1))
        time.sleep_ms(25)
        input.poll()
        assert support.wait_for(lambda: seen == [1]), gesture
        _sched.stop()


def test_touch_pads_and_buttons_use_the_foxbit_gpios():
    machine = _use()
    from espbits import input, api
    machine.TouchPad.values.update({27: 500, 12: 500, 14: 500, 32: 500, 2: 500, 15: 500})
    assert input.pad_is_touched(api.TouchPad.P) is False
    machine.TouchPad.values[12] = 100                       # P0 = pad Y
    time.sleep_ms(25)
    input.poll()
    assert input.pad_is_touched(api.TouchPad.Y) is True
    assert input.pad_is_touched(api.TouchPad.P) is False
    input.on_button_pressed(api.Button.B, lambda: None)     # creates the button pins
    machine.Pin.levels[4] = 0                               # button B on GPIO4
    for _ in range(4):
        input.poll()
        time.sleep_ms(6)
    assert input.button_is_pressed(api.Button.B)
    assert not input.button_is_pressed(api.Button.A)


def test_safe_mode_reads_button_b_on_gpio4():
    support.fresh()
    import sys
    sys.modules.pop("program", None)
    from espbits import boot, _sched, _trace, _board
    _board.use("foxbit")
    _sched.pump = lambda duration_ms=None: _trace.rec("pump")
    import machine
    machine.Pin.levels[4] = 0
    boot.run()
    assert _trace.sink == []


def test_foxbit_blocks_the_oled_with_a_readable_message():
    _use()
    from espbits import oled
    assert support.raises(ValueError, oled.show_text, "x", 0, 0) == "no OLED on the Fox:bit"
