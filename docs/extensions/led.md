# LED extension (`led`)

Blocks for the on-board RGB LEDs and for the LED matrix of the Web-bit V2 and the Fox:bit. Category **LED** (orange). Part of every new project;
it shows up in the Extensions dialog when it was removed.

**Boards:** iot:bit and Matrix-bit have three RGB LEDs; the Web-bit V2 has a 5x5 and the Fox:bit a 7x5 matrix (on the Fox:bit and the Web-bit V2
`set LED` and `show color` address the matrix pixels, `show rainbow` colours the first three pixels).

## Blocks

| Block | What it does |
| --- | --- |
| `set LED I to color` | one LED |
| `show color C` | all LEDs of the board |
| `set LED brightness B` | brightness; the Fox:bit starts at 40 of 255 and caps the total current |
| `show rainbow` | rainbow across the three LEDs |
| `plot x y color C`, `unplot x y` | one pixel of the matrix (Web-bit V2 columns 0..4, Fox:bit columns 0..6, rows 0..4) |
| `clear LEDs` | all off |
| `red green blue`, colour list | colour helpers (0xRRGGBB) |

## Example

```
on start
    set LED brightness 40
    show color red
on button A pressed
    plot x 2 y 2 color blue
```

More: pin pages for the matrix order ([Fox:bit](../pins-foxbit.md), [Web-bit V2](../pins-webbit-v2.md)) - [all extensions](../extensions.md)
