# OLED extension (`oled`)

Text, numbers and simple graphics on the 128x64 OLED display. Category **OLED** (teal). Part of every new project; it shows up in the
Extensions dialog when it was removed.

**Boards:** iot:bit (SH1106, detected by the runtime) and Matrix-bit (controller not identified, probed). The Fox:bit and the Web-bit V2
have no OLED: the blocks stop the program with `no OLED on the <board>`.

## Blocks

| Block | What it does |
| --- | --- |
| `oled show text T at x y` | 8x8 pixel characters, 16 per line |
| `oled show number N at x y` | a number at a pixel position |
| `oled clear` | clears the display |
| `oled draw line x1 y1 x2 y2`, `oled draw rectangle x y width height filled` | lines and rectangles |
| `oled set pixel x y on` | one pixel |
| `oled invert on/off` | inverts the whole display |

## Example

```
on start
    oled clear
    oled show text "Hello" at x 0 y 0
    oled draw rectangle x 0 y 16 width 40 height 20 filled false
```

More: [iot:bit pin page](../pins-iotbit.md) - [all extensions](../extensions.md)
