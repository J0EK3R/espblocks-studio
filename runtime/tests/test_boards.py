# test_boards.py - board selection: pin tables, capability errors, accelerometer (probing, axis mapping) / OLED probing,
# the Web-bit V2 LED matrix text and the touch polarity of the ESP32-S2.
import support
import time

REQUIRED = ("NAME", "TITLE", "HAS_OLED", "HAS_SOUND", "HAS_BLE", "TRANSPORTS", "MATRIX", "OLED_PROBE", "I2C_SDA", "I2C_SCL", "IMU_CANDIDATES",
            "LED_PIN", "LED_COUNT", "LED_BRIGHTNESS", "BUTTON_A", "BUTTON_B", "BUZZER_PIN", "LIGHT_ADC", "LIGHT_ATTEN", "LIGHT_FULL_U16", "SOUND_ADC",
            "TOUCH_PINS", "TOUCH_RISES", "EDGE", "INPUT_ONLY", "STRAPPING", "ADC_PINS", "RESERVED", "SUPERBIT_ADDR")


class _sleep_patched:
    """Context manager: replaces input._sleep_ms for one test and always puts the original back."""

    def __init__(self, fn):
        self.fn = fn

    def __enter__(self):
        from espbits import input
        self.saved = input._sleep_ms
        input._sleep_ms = self.fn

    def __exit__(self, *exc):
        from espbits import input
        input._sleep_ms = self.saved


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


# Vendor "5*5 LED Sequential List" (BPI-Bit-S2), front view, edge connector down: physical strip position at
# every matrix position, rows top to bottom. Written out by hand, not derived from the code under test.
VENDOR_TABLE = [
    [20, 15, 10, 5, 0],
    [21, 16, 11, 6, 1],
    [22, 17, 12, 7, 2],
    [23, 18, 13, 8, 3],
    [24, 19, 14, 9, 4],
]


def test_webbit_pixel_permutation_matches_the_vendor_table():
    _use("webbitv2")
    from espbits import _board
    perm = _board.matrix_perm(_board.cfg())
    assert perm == [VENDOR_TABLE[y][x] for y in range(5) for x in range(5)]
    assert sorted(perm) == list(range(25))


def test_webbit_led_blocks_write_through_the_pixel_order():
    _use("webbitv2")
    import neopixel
    from espbits import led, basic
    led.plot_color(0, 0, 0xFFFFFF)                      # top left of the front view = strip position 20
    np = neopixel.NeoPixel.instances[0]
    assert [i for i, p in enumerate(np.px) if p != (0, 0, 0)] == [20]
    led.plot_color(4, 0, 0xFF0000)                      # top right = strip start
    led.plot_color(4, 4, 0x00FF00)                      # bottom right = 4
    led.plot_color(0, 4, 0x0000FF)                      # bottom left = last pixel
    assert np.px[0] == (40, 0, 0) and np.px[4] == (0, 40, 0) and np.px[24] == (0, 0, 40)
    led.clear()
    assert all(p == (0, 0, 0) for p in np.px)
    led.set_color(7, 0xFFFFFF)                          # "set LED 7" = logical (2, 1) = strip position 11
    assert [i for i, p in enumerate(np.px) if p != (0, 0, 0)] == [VENDOR_TABLE[1][2]]
    led.set_brightness(100)                             # brightness rewrites the frame, same positions
    assert np.px[11] == (100, 100, 100) and sum(1 for p in np.px if p != (0, 0, 0)) == 1
    basic.clear_screen()
    assert all(p == (0, 0, 0) for p in np.px)


def test_webbit_plot_uses_logical_index_and_low_default_brightness():
    _use("webbitv2")
    import neopixel
    from espbits import led
    led.plot_color(2, 1, 0xFFFFFF)
    np = neopixel.NeoPixel.instances[0]
    assert np.px[VENDOR_TABLE[1][2]] == (40, 40, 40)    # brightness starts at 40
    led.unplot(2, 1)
    assert np.px[VENDOR_TABLE[1][2]] == (0, 0, 0)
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


def _set_qmi(machine, addr, x, y, z):
    """Puts raw QMI8658 readings (mg of the chip axes) into the fake I2C device at addr."""
    machine.I2C.mem[(addr, 0x00)] = b"\x05"
    raw = b""
    for v in (x, y, z):
        raw += (v * 8192 // 1000 & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(addr, 0x35)] = raw


# Raw chip values (+ on the axis that points up) -> expected (x, y, z) in our convention. Chip axes of the iot:bit / Matrix-bit:
# X away from the edge connector (logo side), Y towards the GND end (right seen from the front), Z out of the back.
_QMI_POSES = {
    "flat, front up": ((0, 0, -1000), (0, 0, 1000)),
    "upright, logo up": ((1000, 0, 0), (0, 1000, 0)),
    "upright, logo down": ((-1000, 0, 0), (0, -1000, 0)),
    "tilted right": ((0, -1000, 0), (1000, 0, 0)),
    "tilted left": ((0, 1000, 0), (-1000, 0, 0)),
    "face down": ((0, 0, 1000), (0, 0, -1000)),
    "mixed": ((250, -500, -750), (500, 250, 750)),
}


def _check_qmi_poses(board, addr):
    """Every pose of _QMI_POSES must read as expected on the given board with the QMI8658 at addr."""
    for name, (raw, expected) in _QMI_POSES.items():
        machine = _use(board)
        _set_qmi(machine, addr, *raw)
        from espbits import imu
        assert imu.read_mg() == expected, "%s on %s" % (name, board)


def _check_qmi_gestures(board):
    """Gestures follow the physical pose on the given board (QMI8658 at 0x6B)."""
    # LOGO_UP = 4, LOGO_DOWN = 5, TILT_LEFT = 2, TILT_RIGHT = 3 (espbits/input.py)
    for pose, gesture in (("upright, logo up", 4), ("upright, logo down", 5), ("tilted left", 2), ("tilted right", 3)):
        machine = _use(board)
        from espbits import input, _sched
        _set_qmi(machine, 0x6B, *_QMI_POSES[pose][0])
        seen = []
        input.on_gesture(gesture, lambda: seen.append(1))
        time.sleep_ms(25)
        input.poll()
        assert support.wait_for(lambda: seen == [1]), (pose, board)
        _sched.stop()


def test_iotbit_axes_are_swapped_and_signed_for_the_mounted_qmi8658():
    _check_qmi_poses("iotbit", 0x6B)
    _check_qmi_gestures("iotbit")


def test_matrixbit_prefers_the_qmi8658_and_maps_its_axes_like_the_iotbit():
    machine = _use("matrixbit")
    from espbits import _board
    assert _board.cfg().IMU_CANDIDATES[0] == ("qmi8658", 0x6B)
    _check_qmi_poses("matrixbit", 0x6B)
    _check_qmi_poses("matrixbit", 0x6A)
    _check_qmi_gestures("matrixbit")


def test_matrixbit_msa300_fallback_keeps_the_raw_axes():
    # The mounting of an MSA300 on another revision is unknown: no permutation, no sign change.
    machine = _use("matrixbit")
    machine.I2C.mem[(0x26, 0x01)] = b"\x13"
    raw = b""
    for v in (500, -250, 1000):
        raw += ((v * 2048 // 1000 << 2) & 0xFFFF).to_bytes(2, "little")
    machine.I2C.mem[(0x26, 0x02)] = raw
    from espbits import imu
    assert imu.read_mg() == (500, -250, 1000)
    assert imu._driver == "msa300"


def test_imu_axes_without_board_setting_are_the_identity():
    machine = _use("webbitv2")
    from espbits import imu
    assert imu._orient((1, 2, 3), "qmi8658") == (1, 2, 3)
    from espbits import _board
    _board.cfg().IMU_AXES = (2, 0, 1)             # plain tuple: applies to every driver, signs stay +1
    assert imu._orient((1, 2, 3), "msa300") == (3, 1, 2)
    _board.cfg().IMU_AXES = {"qmi8658": (2, 0, 1)}    # dict: only the named driver
    assert imu._orient((1, 2, 3), "msa300") == (1, 2, 3)
    assert imu._orient((1, 2, 3), "qmi8658") == (3, 1, 2)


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


def test_touch_baseline_waits_for_settled_readings():
    """The S2's first touch readings after a power-up are far off (hardware finding): the baseline uses settled ones."""
    machine = _use("webbitv2")
    from espbits import input, api
    machine.TouchPad.values.update({p: 21000 for p in range(1, 7)})      # wrong first reading
    rounds = []

    def settle(ms):
        rounds.append(ms)
        machine.TouchPad.values.update({p: 11000 for p in range(1, 7)})   # normal from the second reading on
    with _sleep_patched(settle):
        input.pad_is_touched(api.TouchPad.P)
    assert input._pad_base == [11000] * 6
    assert len(rounds) == 2                                              # one round to see the change, one to confirm it
    machine.TouchPad.values[1] = 15000                                   # a real touch (> 130 %) is still detected
    input.poll()
    assert input.pad_is_touched(api.TouchPad.P) is True


def test_touch_baseline_search_is_bounded():
    machine = _use("webbitv2")
    from espbits import input, api
    machine.TouchPad.values.update({p: 1000 for p in range(1, 7)})
    n = [0]

    def drifting(ms):
        n[0] += 1
        machine.TouchPad.values.update({p: (1000 * 3 ** n[0]) % 997000 + 1 for p in range(1, 7)})   # never settles
    with _sleep_patched(drifting):
        input.pad_is_touched(api.TouchPad.P)
    assert n[0] == input.BASE_TRIES


S2_PADS = tuple(range(1, 7))
ESP32_PADS = (27, 14, 12, 13, 15, 4)


def _set(machine, pins, value, pad=None):
    """Sets the fake touch reading of all pads (or of pad index `pad` only)."""
    for n, p in enumerate(pins):
        if pad is None or pad == n:
            machine.TouchPad.values[p] = value


def _polls(input, n):
    """n pad polls (the pump polls the pads every 20 ms; the test waits 25 ms)."""
    import time
    for _ in range(n):
        time.sleep_ms(25)
        input.poll()


def _start(board, pins, value):
    """Fresh runtime, all pads at `value`, pads created (baseline taken without waiting)."""
    machine = _use(board)
    from espbits import input, api
    _set(machine, pins, value)
    with _sleep_patched(lambda ms: None):
        input.pad_is_touched(api.TouchPad.P)
    return machine, input, api


def test_a_finger_resting_at_start_is_forgotten_when_it_lifts():
    machine, input, api = _start("webbitv2", S2_PADS, 14000)             # finger on all pads at start: baseline too high
    _set(machine, S2_PADS, 11000)                                         # lifted
    _polls(input, input.FOLLOW_POLLS + 2)
    assert input._pad_base[0] == 11000
    _set(machine, S2_PADS, 15000, 0)
    _polls(input, 1)
    assert input.pad_is_touched(api.TouchPad.P) is True


def test_one_odd_sample_never_moves_the_baseline_s2():
    machine, input, api = _start("webbitv2", S2_PADS, 11000)
    _set(machine, S2_PADS, 6000, 0)                                       # one glitch inside the old factor-2 band
    _polls(input, 1)
    _set(machine, S2_PADS, 11000, 0)
    _polls(input, 2 * input.FOLLOW_POLLS)
    assert input._pad_base[0] == 11000
    assert input.pad_is_touched(api.TouchPad.P) is False                  # the pad stays usable ...
    _set(machine, S2_PADS, 15000, 0)
    _polls(input, 1)
    assert input.pad_is_touched(api.TouchPad.P) is True                   # ... and a touch is still detected


def test_one_odd_sample_never_moves_the_baseline_esp32():
    machine, input, api = _start("iotbit", ESP32_PADS, 500)
    _set(machine, ESP32_PADS, 750, 0)                                     # one sample at 1.5 x the baseline
    _polls(input, 1)
    _set(machine, ESP32_PADS, 500, 0)
    _polls(input, 2 * input.FOLLOW_POLLS)
    assert input._pad_base[0] == 500
    assert input.pad_is_touched(api.TouchPad.P) is False
    _set(machine, ESP32_PADS, 100, 0)
    _polls(input, 1)
    assert input.pad_is_touched(api.TouchPad.P) is True


def test_alternating_readings_are_not_learned():
    machine, input, api = _start("webbitv2", S2_PADS, 11000)
    for _ in range(input.FOLLOW_POLLS):
        _set(machine, S2_PADS, 6000, 0)
        _polls(input, 1)
        _set(machine, S2_PADS, 9000, 0)
        _polls(input, 1)
    assert input._pad_base[0] == 11000


def test_a_baseline_in_the_millions_recovers_and_touches_work():
    machine, input, api = _start("webbitv2", S2_PADS, 4100000)            # the garbage the user's board really produced
    assert input._pad_base[0] == 4100000
    _set(machine, S2_PADS, 11000)
    _polls(input, input.FOLLOW_POLLS + 2)
    assert input._pad_base == [11000] * 6
    _set(machine, S2_PADS, 15000, 2)
    _polls(input, 1)
    assert input._pad_state[2] is True


def test_a_long_touch_is_never_learned_as_idle():
    machine, input, api = _start("webbitv2", S2_PADS, 11000)
    _set(machine, S2_PADS, 30000, 0)
    _polls(input, 4 * input.FOLLOW_POLLS)
    assert input._pad_base[0] == 11000
    assert input._pad_state[0] is True
    machine, input, api = _start("iotbit", ESP32_PADS, 500)               # the ESP32 touch side is downwards
    _set(machine, ESP32_PADS, 100, 0)
    _polls(input, 4 * input.FOLLOW_POLLS)
    assert input._pad_base[0] == 500
    assert input._pad_state[0] is True


def test_esp32_baseline_follows_upwards_when_a_finger_lifts():
    machine, input, api = _start("iotbit", ESP32_PADS, 400)               # finger at start (reading low on the ESP32)
    _set(machine, ESP32_PADS, 700)
    _polls(input, input.FOLLOW_POLLS + 2)
    assert input._pad_base[0] == 700
