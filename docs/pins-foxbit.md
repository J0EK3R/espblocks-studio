# Fox:bit pin map and verification

Board overview with chip, memory and speed score: [Fox:bit](boards/foxbit.md).

Keyestudio / KidsBits Fox:bit, model FB0001. **Supported by the editor (board "Fox:bit"), partly verified on the bench board** (2026-12-28 / 29: chip, flash, I2C devices
0x38 / 0x6B, LED matrix order and colours, text, light sensor, microphone, buzzer, acceleration axes; see `docs/boards/foxbit.md` and
`docs/hardware-test.md`). Everything not named there is still from the manual, the pin diagram and the firmware sources, and no
schematic is available. The board definition is `runtime/espbits/boards/foxbit.py` (mirrored for
the simulator in `sim/profiles.ts`); the hardware test list is `docs/hardware-test.md`, items F1 .. F20.

## Sources

| Short name | Source |
| --- | --- |
| manual | [vendor manual](https://docs.keyestudio.com/projects/FB0001/en/latest/Getting%20started%20with%20Foxbit.html): device table, Arduino and MicroPython examples, example archive, QMI8658 library |
| diagram | the pinout and front / back drawings in the manual (drawings, not photos) |
| firmware | [MicroBlocks](https://bitbucket.org/john_maloney/smallvm) commit `3ac54f23`: `FOXBIT` sections in `vm/ioPrims.cpp`, `vm/sensorPrims.cpp`, `vm/outputPrims.cpp`, and `Libraries/Kits and Boards/Foxbit.ubl` |
| ESP32 | general properties of the ESP32 chip (ADC, touch, strapping), not specific to this board |

Status words: **two sources** = vendor (manual / diagram) and firmware agree; the firmware is maintained separately, but its authors
may have taken numbers from the vendor. **Vendor only** = no second source. **Unverified** = assumption or conflict.

## Board support in the editor

| Topic | Behaviour |
| --- | --- |
| Blocks that work | `show string` / `show number` / `clear screen` (scrolling red text on the 7x5 matrix, a single character stands still and is centred), `plot x y` / `unplot x y` (x 0 .. 6, y 0 .. 4), `set LED`, `show color`, `set LED brightness`, `show rainbow` (colours the first three pixels), buttons A / B, touch, light, sound, acceleration and gestures, buzzer and melodies, edge pins, NeoPixel strips, Super:bit, WiFi / MQTT, Bluetooth upload |
| Blocks that stop with a message | OLED blocks: `no OLED on the Fox:bit` |
| Touch blocks | P = logo pad (GPIO27); Y T H O N = edge pins P0, P1, P2, P6, P12 (GPIO12, 14, 32, 2, 15); relative 30 % rule |
| Outputs on strapping pins | P0, P6, P12 and P16 may be outputs (`STRAPPING_OUT_OK`); P5 / P11 (buttons) and P4 (pad) stay read only, P3 (LED data) is neither read nor written |
| ADC2 and WiFi | analog reads on P0, P1, P3 .. P7, P10 .. P12 work only while the WiFi station interface is off (no WiFi connect, no ESP-NOW upload service, no Radio blocks); afterwards the program stops with "pin P1 (GPIO14) is on ADC2, which does not work while WiFi is on" (P2 stays usable) |
| LED brightness | starts at 40 of 255; the sum of all colour channels is capped (`LED_MAX_SUM`, about 225 mA estimated); `set LED brightness 255` + white is scaled down. The simulator does not model the cap |
| Pixel order | logical index `y * 7 + x`; the physical order on the data line is `MATRIX_ORDER` / `MATRIX_FLIP_X` / `MATRIX_FLIP_Y` in `foxbit.py` (default: row by row, firmware order) |
| IMU | probes 0x6B, then 0x6A; neither answering gives a flat board; axis signs `IMU_SIGN = (-1, -1, -1)` |
| Flasher | unchanged: `ESP32_GENERIC` (4 MB layout), detected as "ESP32"; USB filter vendor 0x1A86 (CH340) |

### Not supported yet (no blocks)

AHT20 temperature / humidity (I2C 0x38), the SD card slot (P13 .. P16 stay plain edge pins) and the supply current sensor (GPIO36 is reserved
for it). Open: the SD example of the vendor does not match MicroPython, the current scale is ambiguous (see conflicts below).

## Board overview

| Item | Value | Status |
| --- | --- | --- |
| Chip | module ESP32-WROOM-32E, marking "MGN4" (photo); the chip is an **ESP32-D0WD-V3, revision v3.1** (`esptool flash-id`, 2026-12-29); dual core, 240 MHz (MicroPython starts at 160 MHz), 520 KB SRAM | read from the board; the manual says ESP32-D0WDQ6, which is wrong for this board; F1 done |
| Flash | 4 MB (manufacturer 0x46, device 0x4016: `esptool flash-id` reports 4 MB; `esp.flash_size()` = 4194304) | read from the board (2026-12-29) |
| PSRAM | none | `esptool` lists no PSRAM; the MicroPython heap is 161 KB after boot, that of a chip without PSRAM (2026-12-29) |
| USB | USB-C; serial chip CH340C (photo), two J3Y transistors next to it (typical auto-reset circuit) | function of the automatic reset still to be tested (F1) |
| Supply | USB, PH2.0 connector (silkscreen "IN:3.6~5V", photo), or edge connector; logic 3.3 V | photo for the connector; rest vendor only |
| Maximum current | 1000 mA with all LEDs lit | vendor only |
| Buttons / LEDs on the back | RESET; TX, RX, POW | diagram |

## On-board devices

| Function | GPIO / address | Status |
| --- | --- | --- |
| Button A / B (active low, internal pull-up) | GPIO0 (P5) / GPIO4 (P11) | two sources |
| Touch pad (front, "logo") | GPIO27 (P4) | two sources; threshold unverified (see conflicts) |
| 35 x WS2812-2020, GRB | GPIO13 (P3) | two sources |
| Buzzer | GPIO33, not on the edge connector | two sources; both drive it with a tone signal; the photo shows it driven through a J3Y transistor |
| Light sensor ALS-PT19-315C | GPIO39 (ADC1, input only), not on the edge connector | two sources; polarity unverified |
| Microphone | GPIO35 (ADC1, input only), not on the edge connector | two sources; level scaling unverified |
| Supply current, INA180A1 amplifier | GPIO36 (ADC1, input only), not on the edge connector | two sources for the pin; scaling unverified |
| I2C SDA / SCL | GPIO21 (P20) / GPIO22 (P19) | two sources |
| IMU QMI8658C (marking "8658") | I2C **0x6B** | photo: 0 ohm link at 0X6B, 0X6A pads empty; 0x6A probed as fallback for other revisions |
| Temperature / humidity AHT20 | I2C 0x38 | AHT20 marking readable on the photo; address from the firmware |
| SD card (SPI) | CS GPIO5 (P16), MOSI GPIO23 (P15), MISO GPIO19 (P14), SCK GPIO18 (P13) | slot visible on the photo; pins vendor only |
| OLED, magnetometer, separate RGB LEDs | - | not mentioned in any source |

## Edge connector

The P numbers follow the micro:bit contact order. The diagram prints only GPIO numbers, the firmware lists GPIOs by P number; both
give the same GPIO for all 19 signals (**two sources**). "Strap" = level sampled at reset. The ADC, touch, DAC and strap columns are
ESP32 properties.

| Pin | GPIO | On-board use | ADC | Touch | Strap | Remark |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | 12 | - | ADC2 | yes | **yes** | must not be high at reset |
| P1 | 14 | - | ADC2 | yes | - | |
| P2 | 32 | - | **ADC1** | yes | - | only edge pin with analog input while WiFi is on |
| P3 | 13 | LED matrix data | ADC2 | yes | - | shared with the matrix |
| P4 | 27 | touch pad | ADC2 | yes | - | shared with the pad |
| P5 | 0 | button A | ADC2 | yes | **yes** | low at reset = bootloader |
| P6 | 2 | - | ADC2 | yes | **yes** | must be low or open to enter the bootloader |
| P7 | 25 | - | ADC2 | - | - | DAC1 |
| P8 | 17 | - | - | - | - | |
| P9 | 16 | - | - | - | - | |
| P10 | 26 | - | ADC2 | - | - | DAC2 |
| P11 | 4 | button B | ADC2 | yes | - | |
| P12 | 15 | - | ADC2 | yes | **yes** | low at reset only mutes the boot log |
| P13 | 18 | SD SCK | - | - | - | |
| P14 | 19 | SD MISO | - | - | - | |
| P15 | 23 | SD MOSI | - | - | - | |
| P16 | 5 | SD CS | - | - | **yes** | SDIO timing only, no effect on a normal boot |
| P17, P18 | - | 3.3 V contacts | - | - | - | no GPIO |
| P19 | 22 | I2C SCL | - | - | - | |
| P20 | 21 | I2C SDA | - | - | - | |

The remaining contacts are 3.3 V ("V") and GND ("G" and its neighbours). None of the edge pins is input only: GPIO35, 36 and 39 are
used on the board only. The diagram marks analog input on P0-P4 and P10 only; the other ADC2 pins above follow from the ESP32.

## LED matrix

Seven columns by five rows when the edge connector points down, 35 pixels on GPIO13, colour order GRB (two sources).

**The pixel order is a conflict between the sources:**

| Source | Order | Index |
| --- | --- | --- |
| firmware (5x5 display emulation and scrolling text) | row by row, 7 per row, every row left to right | `y * 7 + x`, x 0..6, y 0..4 |
| manual (Arduino example) | serpentine, 5 per row, 7 rows, odd rows reversed | `y * 5 + x` for even y, `y * 5 + 4 - x` for odd y, x 0..4, y 0..6 |

The firmware order is the better candidate, because its text output would be unreadable with a wrong order. The vendor example lights all
LEDs one after the other and therefore looks plausible with any wiring. Unverified until a test lights single pixels: with the
firmware order, pixel 0 is top left, 6 top right, 7 below pixel 0 and 34 bottom right.

## I2C address of the IMU

| Source | Address |
| --- | --- |
| manual, MicroPython example | 0x6A |
| vendor QMI8658 Arduino library (fixed value) | 0x6B |
| firmware | 107 = 0x6B |
| diagram, back side | two marked positions "0X6A" and "0X6B"; a part is drawn on 0X6B, the 0X6A pads are drawn empty |

The photo of the real board settles it: a 0 ohm link is fitted at 0X6B and the 0X6A pads are empty, so the address is 0x6B (F3 still confirms it with a scan). Most sources point to 0x6B. The MicroPython example is weak evidence: it only writes register 0x02 (CTRL1) and never sets CTRL7
(0x08), which the vendor library and the firmware use to enable the sensors. The runtime still probes both addresses for other board revisions, 0x6B first (the
Matrix-bit runtime already does this).

Axes: the firmware negates all three raw acceleration axes. The diagram prints an X / Y / Z cross on the back. Signs are unverified.

## Restrictions

* **P0 (GPIO12) selects the flash voltage at reset.** If an add-on pulls it high, the ESP32 supplies 1.8 V to its flash and a
  3.3 V module does not boot (unless the voltage is fixed by eFuse, unknown here). Do not connect pull-ups to P0.
* **P5 (GPIO0)** low at reset (button A held) starts the bootloader. **P6 (GPIO2)** pulled high by an add-on can prevent flashing.
* **ADC2 does not work while WiFi is active:** no analog input on P0, P1, P3-P7, P10-P12. Only P2 remains. The on-board light sensor,
  microphone and current sensor are on ADC1 and not affected.
* **P3 carries the LED data:** a signal on P3 makes the LEDs flicker, and LED output appears on P3.
* **P4, P5, P11** are wired to the touch pad and the buttons. Never drive P5 or P11 as outputs: a pressed button may short them to
  GND (button circuit unverified).
* **P13-P16** are shared with the SD card slot; add-ons on these pins can collide with an inserted card.
* **LED current:** the vendor states up to 1000 mA with all LEDs lit, more than the 500 mA of a USB 2.0 port. Start with a low
  brightness (the Web-bit V2 uses 40 of 255).

## Comparison with the iot:bit (shared blocks)

| Topic | iot:bit | Fox:bit |
| --- | --- | --- |
| Display | OLED | none; 7x5 LED matrix |
| RGB LEDs | 3 on GPIO17 (P7) | 35 on GPIO13 (P3); P7 is free |
| I2C SDA / SCL | GPIO23 / GPIO22 | **GPIO21** / GPIO22 (still P20 / P19) |
| P15 | GPIO21 | GPIO23 (GPIO21 and 23 are swapped between P15 and P20) |
| P12 | not connected | GPIO15 |
| Buttons A / B | GPIO0 (P5) / GPIO2 (P11) | GPIO0 (P5) / GPIO4 (P11); B is no strapping pin |
| Buzzer | GPIO16 (P6) | GPIO33, P6 is free |
| Light / sound | GPIO39 (P4) / GPIO36 (P10) | GPIO39 / GPIO35, both not on the edge |
| Touch pads | six (P Y T H O N) | one (P4); P0, P1, P2, P6, P12 are free touch-capable contacts |
| Analog with WiFi | P0-P4, P10 | P2 only |
| Input-only edge pins | P2, P3, P4, P10 | none |
| Flash | 8 MB | 4 MB |

The iot:bit rule "no outputs on strapping pins" would refuse P0, P5, P6 and P12 here. The board definition needs a decision
for P0, P6 and P12.

### Super:bit (all unverified, conclusions from the pin map only)

* Motors, servos and steppers only need I2C on P19 / P20. Address 0x40 does not collide with 0x38, 0x6A or 0x6B.
* The RGB LEDs on P12 are reachable (GPIO15), unlike on the iot:bit.
* The buzzer on P0 is on GPIO12: check that the add-on does not pull P0 high at reset.
* Sensor ports: P1 P2, P10 P9 and P7 P8 have no on-board use. P0 P3 collides with the LED matrix, P5 P11 with the buttons, P4 P6
  with the touch pad.
* Supply through the edge connector (direction, current, together with USB) is not documented well enough: check before connecting.

## Conflicts between the sources

* **IMU address** and **pixel order:** see above.
* **Matrix size:** the manual says "5x7" and calls it 5 wide and 7 high; the drawings and the firmware show 7 columns and 5 rows.
* **Touch threshold:** below 40 (manual, Arduino), below 500 (manual, MicroPython), below 35 (firmware). The scales may differ;
  use a value relative to the idle reading and measure it.
* **Touch pins:** the manual counts 7. The ESP32 allows touch on 9 edge pins; the firmware menu offers P0, P1, P2, P4, P6, P12 and "logo"
  (= P4).
* **Current sensor:** the vendor code divides the voltage by 0.1 but labels the factor both "A/V" and "100 mV/A". With the INA180A1
  gain of 20 a 0.1 ohm shunt (R100 on the photo, next to the 6-lead SOT23 current sense part) would give 2 V/A at GPIO36
  (computed, unverified; the vendor code only divides by 0.1). The firmware pin table has GPIO36 at index 23, its Fox:bit
  library reads index 36, which is outside that table.
* **SD card in MicroPython:** the vendor example passes an SPI object and `cs` to `machine.SDCard`, which does not match the
  MicroPython ESP32 interface.

## Open points: check on the board

1. Photos, front and back: done (2026-12-27). Module ESP32-WROOM-32E "MGN4", CH340C, IMU 0x6B, R100 = 0.1 ohm, 7 x 5 matrix confirmed.
   Not provable from photos: pixel order (all LEDs have the same orientation, F4 stays open) and the auto-reset function.
2. `esptool flash_id`: chip type and flash size; does the automatic reset into the bootloader work?
3. I2C scan on SDA 21 / SCL 22: expect 0x38 and either 0x6A or 0x6B; report every other address.
4. LED matrix: light pixels 0, 6, 7 and 34 one at a time at low brightness and note the positions; check red / green order.
5. Touch pad: idle and touched reading. Buttons A and B: active low?
6. Light sensor (covered / lit), microphone (quiet / loud), buzzer tone.
7. IMU: axis signs with the board flat, standing and tilted (derived from the silkscreen axis cross: X to the G end of the edge connector, Y to the edge connector, Z out of the back; `IMU_SIGN = (-1, -1, -1)`, final check F8).
8. Current sensor: raw value with the LEDs off and on, compared with a USB meter.
9. SD card slot with the documented pins; does an inserted card disturb P13-P16?
10. Super:bit: supply direction, level of P0 at reset, I2C scan with 0x40.
