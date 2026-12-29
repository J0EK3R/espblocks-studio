# test_oled.py - OLED: init sequences per controller, page transfer, text wrapping, drawing.
import support


def _setup(controller=None):
    support.fresh()
    import machine
    from espbits import oled, basic, _board
    if controller:
        _board.cfg().OLED_CONTROLLER = controller
    return machine, oled, basic


def _writes(machine):
    return [e for e in machine.I2C.log if e[0] == "w"]


def test_ssd1306_init_and_page_transfer():
    machine, oled, basic = _setup("ssd1306")
    oled.set_pixel(0, 0, True)
    oled.flush()
    w = _writes(machine)
    assert w[0] == ("w", 0x3C, b"\x00\xae")                # display off first
    assert ("w", 0x3C, b"\x00\x20") in w                   # addressing mode command
    assert ("w", 0x3C, b"\x00\xb0\x00\x10") in w          # page 0, column 0
    data = [e for e in w if e[2][:1] == b"\x40"]
    assert len(data) == 8 and all(len(e[2]) == 129 for e in data)
    assert data[0][2][1] == 0x01                           # pixel (0,0) = bit 0 of byte 0


def test_sh1106_uses_two_column_offset():
    machine, oled, basic = _setup("sh1106")
    oled.set_pixel(5, 9, True)
    oled.flush()
    w = _writes(machine)
    # per page: cmd 0xB0|page, low column nibble 0x02, high column nibble 0x10
    assert ("w", 0x3C, b"\x00\xb1\x02\x10") in w
    data = [e for e in w if e[2][:1] == b"\x40"]
    frame = data[8:]                                         # the first 8 writes clear the RAM at init
    assert frame[1][2][1 + 5] == 0x02                        # y=9 -> page 1, bit 1


def test_show_string_wraps_at_16_columns():
    machine, oled, basic = _setup()
    basic.show_string("A" * 20)
    sink = support.trace()
    assert sink == [["oled.clear"], ["oled.text", 0, 0, "A" * 16], ["oled.text", 0, 8, "A" * 4]]


def test_show_number_uses_javascript_format():
    machine, oled, basic = _setup()
    basic.show_number(5.0)
    sink = support.trace()
    assert sink[-1] == ["oled.text", 0, 0, "5"]


def test_draw_primitives_modify_buffer():
    machine, oled, basic = _setup()
    oled.draw_rect(10, 10, 4, 3, True)
    assert oled._fb.pixel(10, 10) == 1 and oled._fb.pixel(13, 12) == 1
    oled.draw_line(0, 0, 3, 0)
    assert oled._fb.pixel(2, 0) == 1
    oled.clear()
    assert oled._fb.pixel(10, 10) == 0


def test_invert_sends_command():
    machine, oled, basic = _setup()
    oled.invert(True)
    assert ("w", 0x3C, b"\x00\xa7") in _writes(machine)
    oled.invert(False)
    assert ("w", 0x3C, b"\x00\xa6") in _writes(machine)


def test_sh1106_init_clears_the_whole_132_column_ram():
    machine, oled, basic = _setup("sh1106")
    oled.set_pixel(0, 0, True)
    oled.flush()
    w = _writes(machine)
    clears = [e for e in w if e[2] == b"\x40" + bytes(132)]
    assert len(clears) == 8                                  # every page, the two columns each side of the picture included
    assert ("w", 0x3C, b"\x00\xb7\x00\x10") in w          # the last page was addressed from column 0
    assert w.index(clears[0]) < w.index(("w", 0x3C, b"\x00\xb0\x02\x10"))   # before the first picture page


def test_ssd1306_init_writes_no_extra_ram_clear():
    machine, oled, basic = _setup("ssd1306")
    oled.set_pixel(0, 0, True)
    oled.flush()
    assert [e for e in _writes(machine) if len(e[2]) == 133] == []


def test_iotbit_and_matrixbit_detect_their_controller():
    support.fresh()
    from espbits import _board
    _board.use("iotbit")
    assert _board.cfg().OLED_CONTROLLER == "auto"
    _board.use("matrixbit")
    assert _board.cfg().OLED_CONTROLLER == "auto"


def test_auto_detects_an_sh1106_by_reading_the_ram_back():
    support.fresh()
    import machine
    from espbits import oled, _board
    _board.use("matrixbit")
    machine.I2C.present[:] = [0x3C]
    machine.I2C.readable_ram = True
    oled.set_pixel(5, 9, True)
    oled.flush()
    w = _writes(machine)
    assert ("w", 0x3C, b"\x00\xb1\x02\x10") in w          # 2 column offset = SH1106


def test_auto_falls_back_to_ssd1306_when_the_ram_cannot_be_read():
    support.fresh()
    import machine
    from espbits import oled, _board
    _board.use("matrixbit")
    machine.I2C.present[:] = [0x3C]
    oled.set_pixel(5, 9, True)
    oled.flush()
    w = _writes(machine)
    assert ("w", 0x3C, b"\x00\xb1\x00\x10") in w          # offset 0 = SSD1306 (the read raised OSError)
    assert [e for e in w if len(e[2]) == 133] == []


def test_detection_leaves_no_probe_bytes_in_the_ram():
    machine, oled, basic = _setup("auto")
    machine.I2C.present[:] = [0x3C]
    oled.detect_controller(machine.I2C(0), 0x3C)             # an SSD1306: the read raises OSError
    w = _writes(machine)
    probe = w.index(("w", 0x3C, b"\x40\xa5\x5a\x3c"))
    assert ("w", 0x3C, b"\x40\x00\x00\x00") in w[probe + 1:]       # zeroed again afterwards
    assert w[-1] == ("w", 0x3C, b"\x40\x00\x00\x00")
