# test_boards.py - board selection: pin tables, capability errors, accelerometer / OLED probing,
# the Web-bit V2 LED matrix text and the touch polarity of the ESP32-S2.
import support

REQUIRED = ("NAME", "TITLE", "HAS_OLED", "HAS_SOUND", "HAS_BLE", "TRANSPORTS", "MATRIX", "OLED_PROBE", "I2C_SDA", "I2C_SCL", "IMU_CANDIDATES",
            "LED_PIN", "LED_COUNT", "LED_BRIGHTNESS", "BUTTON_A", "BUTTON_B", "BUZZER_PIN", "LIGHT_ADC", "SOUND_ADC",
            "TOUCH_PINS", "TOUCH_RISES", "EDGE", "INPUT_ONLY", "STRAPPING", "ADC_PINS", "RESERVED", "SUPERBIT_ADDR")


def _use(board):
    """Fresh runtime with the given board selected; returns the machine fake."""
    support.fresh()
    import machine
    from espbits import _board
    _board.use(board)
    return machine


def test_every_board_table_is_complete_and_consistent():
    for board in ("iotbit", "matrixbit", "webbitv2", "foxbit"):
        _use(board)
        from espbits import _board
        c = _board.cfg()
        for name in REQUIRED:
            assert hasattr(c, name), "%s misses %s" % (board, name)
        assert c.NAME == board
        assert len(c.TOUCH_PINS) == 6
        assert len(set(c.EDGE.values())) == len(c.EDGE), "two edge pins share a GPIO on " + board
        for gpio in (c.LED_PIN, c.BUTTON_A, c.BUTTON_B, c.BUZZER_PIN):
            assert gpio in c.RESERVED, "GPIO%d of %s is not protected" % (gpio, board)


def test_only_the_s2_board_has_no_ble():
    flags = {}
    for board in ("iotbit", "matrixbit", "webbitv2", "foxbit"):
        _use(board)
        from espbits import _board
        flags[board] = _board.cfg().HAS_BLE
    assert flags == {"iotbit": True, "matrixbit": True, "webbitv2": False, "foxbit": True}


def test_transports_tuple_matches_the_hardware():
    found = {}
    for board in ("iotbit", "matrixbit", "webbitv2", "foxbit"):
        _use(board)
        from espbits import _board
        c = _board.cfg()
        found[board] = tuple(c.TRANSPORTS)
        assert c.HAS_BLE == ("ble" in c.TRANSPORTS)
    assert found == {"iotbit": ("ble", "espnow", "mqtt"), "matrixbit": ("ble", "espnow", "mqtt"), "webbitv2": ("espnow", "mqtt"),
                     "foxbit": ("ble", "espnow", "mqtt")}


def test_webbit_edge_table_matches_the_vendor_gpio_table():
    _use("webbitv2")
    from espbits import _board
    e = _board.cfg().EDGE
    assert (e[0], e[1], e[2], e[3], e[12], e[13], e[16], e[19], e[20]) == (17, 1, 2, 3, 21, 36, 34, 16, 15)


def test_webbit_pin_rules_follow_the_s2():
    _use("webbitv2")
    from espbits import pins
    assert pins.resolve(3, "out") == 3                 # input only on the ESP32, a normal pin on the S2
    assert pins.resolve(12, "out") == 21               # P12 exists on the Web-bit
    assert "used by the buzzer" in support.raises(ValueError, pins.resolve, 0, "out")
    assert "no analog input" in support.raises(ValueError, pins.resolve, 12, "adc")    # GPIO21 has no ADC1
    assert pins.resolve(5, "adc") == 5
    assert "not connected" in support.raises(ValueError, pins.resolve, 17, "in")


def test_webbit_has_no_oled_imu_or_microphone():
    machine = _use("webbitv2")
    from espbits import oled, input, api
    assert support.raises(ValueError, oled.show_text, "x", 0, 0) == "no OLED on the Web-bit V2"
    assert support.raises(ValueError, input.acceleration, api.Dimension.X) == "no accelerometer on the Web-bit V2"
    assert support.raises(ValueError, input.on_gesture, api.Gesture.SHAKE, lambda: None) == "no accelerometer on the Web-bit V2"
    assert support.raises(ValueError, input.sound_level) == "no microphone on the Web-bit V2"
    assert machine.I2C.log == []                       # nothing was sent to a bus


def test_webbit_light_level_is_the_average_of_both_sensors():
    machine = _use("webbitv2")
    from espbits import input
    machine.ADC.values[12] = 0
    machine.ADC.values[13] = 65535
    assert input.light_level() == 127


def test_iotbit_has_no_led_matrix():
    _use("iotbit")
    from espbits import led
    assert support.raises(ValueError, led.plot_color, 0, 0, 0xFF0000) == "no LED matrix on the iot:bit"


def test_webbit_text_scrolls_on_the_matrix_and_clears():
    _use("webbitv2")
    import neopixel
    from espbits import basic, led
    from espbits import matrix
    matrix.SCROLL_MS = 1
    seen = []
    real = led.set_frame
    led.set_frame = lambda colors: (seen.append(list(colors)), real(colors))[1]
    basic.show_string("HI")
    np = neopixel.NeoPixel.instances[0]
    assert np.n == 25 and np.pin.num == 18
    assert len(seen) == 2 * 6 + 5                       # one frame per column step
    assert max(sum(1 for c in f if c) for f in seen) > 5   # something was lit
    assert all(c == 0 for c in seen[-1])                # ends empty
    assert support.trace() == [["matrix.text", "HI"]]
    basic.show_number(7)                                # single character: static, no scrolling
    assert (40, 0, 0) in np.px                          # red at the low default brightness
    basic.clear_screen()
    assert all(p == (0, 0, 0) for p in np.px)


def test_webbit_plot_uses_row_major_index_and_low_default_brightness():
    _use("webbitv2")
    import neopixel
    from espbits import led
    led.plot_color(2, 1, 0xFFFFFF)
    np = neopixel.NeoPixel.instances[0]
    assert np.px[1 * 5 + 2] == (40, 40, 40)             # brightness starts at 40
    led.unplot(2, 1)
    assert np.px[7] == (0, 0, 0)
    assert "outside the 5x5" in support.raises(ValueError, led.plot_color, 5, 0, 1)


def test_webbit_touch_reading_rises_on_the_s2():
    machine = _use("webbitv2")
    from espbits import input, api
    machine.TouchPad.values.update({p: 500 for p in range(1, 7)})
    assert input.pad_is_touched(api.TouchPad.P) is False
    machine.TouchPad.values[1] = 800
    import time
    time.sleep_ms(25)
    input.poll()
    assert input.pad_is_touched(api.TouchPad.P) is True


def test_matrixbit_probes_msa300_and_falls_back_to_a_flat_board():
    machine = _use("matrixbit")
    from espbits import input, api
    assert input.acceleration(api.Dimension.Z) == 1000          # nothing answers: flat board, no error
    machine = _use("matrixbit")
    machine.I2C.mem[(0x26, 0x01)] = b"\x13"
    raw = b""
    for v in (500, -250, 1000):
        raw += ((v * 2048 // 1000 << 2) & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(0x26, 0x02)] = raw
    from espbits import input as inp
    assert [inp.acceleration(d) for d in (api.Dimension.X, api.Dimension.Y, api.Dimension.Z)] == [500, -250, 1000]
    assert ("m", 0x26, 0x11, b"\x00") in machine.I2C.log        # normal power mode


def test_matrixbit_probes_the_oled_and_ignores_drawing_without_one():
    machine = _use("matrixbit")
    from espbits import oled
    machine.I2C.present[:] = [0x3D]
    oled.set_pixel(0, 0, True)
    oled.flush()
    assert any(e[0] == "w" and e[1] == 0x3D for e in machine.I2C.log)
    machine = _use("matrixbit")
    from espbits import oled
    machine.I2C.present[:] = []
    oled.set_pixel(0, 0, True)          # only the frame buffer changes
    oled.invert(True)
    oled.flush()
    assert machine.I2C.log == []


def _glyph_lines(path):
    """Returns {char: 25 character glyph} parsed from the glyph lines of a font file (same layout in .py and .ts)."""
    table = {}
    for line in open(path):
        line = line.strip()
        if line[2:5] in ("': ", '": ') and line.endswith('",') and len(line) > 30:
            table[line[1]] = line[-27:-2]      # line looks like  'A': ".###.....",
    return table


def test_font_tables_of_runtime_and_simulator_match():
    support.fresh()
    from espbits import _font5
    py = _glyph_lines("runtime/espbits/_font5.py")
    assert len(py) > 40 and py == _font5.GLYPHS
    assert _glyph_lines("sim/font5.ts") == py
    assert 'UNKNOWN5 = "%s"' % _font5.UNKNOWN in open("sim/font5.ts").read()
