# test_neopixel.py - external strips: pin rules, colour maths, buffered vs immediate calls.
import support


def _setup():
    support.fresh()
    import neopixel
    from espbits import api, neopixel as np_api, _sched
    return neopixel, api, np_api, _sched


def test_create_uses_the_gpio_of_the_edge_pin():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(api.DigitalPin.P8, 8, api.NeoPixelColorOrder.GRB)
    obj = hw.NeoPixel.instances[-1]
    assert obj.pin.num == 26 and obj.n == 8
    _sched.stop()


def test_pin_and_size_rules():
    hw, api, np_api, _sched = _setup()
    assert "not connected" in support.raises(ValueError, np_api.create, 12, 8, 1)
    assert "input only" in support.raises(ValueError, np_api.create, 2, 8, 1)
    assert "LEDs" in support.raises(ValueError, np_api.create, 7, 8, 1)
    assert "1..300" in support.raises(ValueError, np_api.create, 8, 301, 1)
    np_api.create(8, 300, 1)
    assert "already used" in support.raises(ValueError, np_api.create, 8, 4, 1)   # same pin twice
    _sched.stop()


def test_show_color_and_buffered_set_pixel():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(8, 4, api.NeoPixelColorOrder.GRB)
    obj = hw.NeoPixel.instances[-1]
    strip.show_color(0x102030)
    assert obj.px == [(0x10, 0x20, 0x30)] * 4
    writes = obj.writes
    strip.set_pixel_color(1, 0xFF0000)
    assert obj.writes == writes                          # buffered until show()
    strip.show()
    assert obj.px[1] == (255, 0, 0) and obj.px[0] == (0x10, 0x20, 0x30)
    strip.set_pixel_color(9, 0xFF0000)                    # outside: ignored
    strip.clear()
    strip.show()
    assert obj.px == [(0, 0, 0)] * 4
    _sched.stop()


def test_brightness_and_color_order():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(8, 1, api.NeoPixelColorOrder.RGB)
    obj = hw.NeoPixel.instances[-1]
    strip.set_brightness(128)
    strip.show_color(0xFF8000)
    assert obj.px[0] == (64, 255 * 128 // 255, 0)        # RGB wire order: green and red swapped
    assert support.trace()[-1] == ["np.show", 8, 1, "804000"]
    _sched.stop()


def test_rainbow_hues():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(8, 6, 1)
    strip.show_rainbow(0, 360)                           # hues 0,60,...,300
    obj = hw.NeoPixel.instances[-1]
    assert obj.px == [(255, 0, 0), (255, 255, 0), (0, 255, 0), (0, 255, 255), (0, 0, 255), (255, 0, 255)]
    _sched.stop()


def test_gradient_shift_and_rotate():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(8, 3, 1)
    strip.show_gradient(0x000000, 0xFF0000)
    obj = hw.NeoPixel.instances[-1]
    assert obj.px == [(0, 0, 0), (128, 0, 0), (255, 0, 0)]
    strip.shift(1)
    strip.show()
    assert obj.px == [(0, 0, 0), (0, 0, 0), (128, 0, 0)]
    strip.rotate(-1)
    strip.show()
    assert obj.px == [(0, 0, 0), (128, 0, 0), (0, 0, 0)]
    _sched.stop()


def test_program_end_switches_the_strip_off():
    hw, api, np_api, _sched = _setup()
    strip = np_api.create(8, 2, 1)
    strip.show_color(0xFFFFFF)
    _sched.stop()
    assert hw.NeoPixel.instances[-1].px == [(0, 0, 0)] * 2
