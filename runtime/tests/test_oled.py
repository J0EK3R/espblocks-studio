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
    assert data[1][2][1 + 5] == 0x02                       # y=9 -> page 1, bit 1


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
