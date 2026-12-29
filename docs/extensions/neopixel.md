# NeoPixel extension (`neopixel`)

External WS2812 / NeoPixel LED strips on any free pin. Category **NeoPixel** (green). Depends on `pins` and `led` (the colour blocks).

**Boards:** all four. The three RGB LEDs of the board stay in the `led` extension.

## Blocks

| Block | What it does |
| --- | --- |
| `NeoPixel at pin P with N LEDs as GRB / RGB` | creates a strip (1 to 300 LEDs) and stores it in a variable `strip` |
| `strip show color C` | one colour on the whole strip |
| `strip set pixel color at I to C` | sets one pixel, visible after `show` |
| `strip show` | sends the pixel data |
| `strip clear` | all pixels off, visible after `show` |
| `strip set brightness B` | applied by `show` |
| `strip show rainbow from A to B`, `strip show gradient from C to D` | patterns along the strip |
| `strip shift pixels by N`, `strip rotate pixels by N` | moves the pixels, visible after `show` |

Colours are 0xRRGGBB; the colour blocks of the LED extension work in all colour slots.

## Example

```
on start
    set strip to NeoPixel at pin P8 with 8 LEDs as GRB
    strip set brightness 40
    strip show rainbow from 1 to 360
```

## Limits

* The pin must be free: not a button, the buzzer, the I2C pins or the on-board LED pin, no strapping pin and not input only.
* Two strips cannot share a pin. All strips are switched off when the program ends.
* Power: 300 LEDs at full white need about 18 A. Use the brightness block and a separate supply.

More: [extensions.md](../extensions.md#neopixel-neopixel) - [all extensions](../extensions.md)
