# test_led.py - the three NeoPixels: colour order values, brightness scaling, rainbow, clear.
import support


def _setup():
    support.fresh()
    import neopixel
    from espbits import led
    return neopixel, led


def test_set_color_writes_rgb_tuple():
    neopixel, led = _setup()
    led.set_color(1, 0x102030)
    np = neopixel.NeoPixel.instances[0]
    assert np.n == 3 and np.pin.num == 17
    assert np.px[1] == (0x10, 0x20, 0x30)
    assert np.writes >= 1


def test_brightness_scales_all_channels():
    neopixel, led = _setup()
    led.show_color(0xFFFFFF)
    led.set_brightness(128)
    np = neopixel.NeoPixel.instances[0]
    assert np.px[0] == (128, 128, 128)


def test_rainbow_and_clear():
    neopixel, led = _setup()
    led.rainbow()
    np = neopixel.NeoPixel.instances[0]
    assert np.px == [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
    led.clear()
    assert np.px == [(0, 0, 0)] * 3


def test_rgb_clamps_channels():
    neopixel, led = _setup()
    assert led.rgb(300, -5, 128) == 0xFF0080


def test_invalid_index_is_ignored():
    neopixel, led = _setup()
    led.set_color(7, 0xFF0000)
    assert neopixel.NeoPixel.instances[0].px == [(0, 0, 0)] * 3
