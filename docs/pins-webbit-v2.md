# Web-bit V2 pin map and verification

Board overview with chip, memory and speed score: [Web-bit V2](boards/webbitv2.md).

Source: the vendor GPIO table and the feature picture (task reference material, `ref/webbit_v2_pin.png`). **Verified on a board** (PCB V2.0.1): LED matrix, buttons, touch, buzzer, light sensors (2026-12-28 / 2026-12-29, see below and `docs/hardware-test.md`, items 28-34); the rest is still from the vendor table. The chip is an **ESP32-S2** (not an ESP32): MicroPython
`ESP32_GENERIC_S2`, native USB (no USB-serial chip), the board has a BOOT and a RST button.

Pin table in the runtime: `runtime/espbits/boards/webbitv2.py`; simulator profile: `sim/profiles.ts`.

## On-board peripherals

| Function | GPIO | Status |
| --- | --- | --- |
| 5x5 WS2812 RGB LED matrix | GPIO18 | from the table; pixel order column by column from the top right (vendor list, see below), verified on hardware (camera check) |
| Button A / B (active low) | GPIO38 / GPIO33 | from the table |
| Buzzer | GPIO17 (= P0, DAC1) | from the table; driven by PWM like the iot:bit buzzer |
| Thermistor | GPIO14 (ADC2) | no block yet |
| Light sensor left / right | GPIO12 / GPIO13 (ADC2) | `light level` = average of both; verified with a person 2026-12-29: brighter = higher (1..12 in a dark room, up to 131 of 255 under a phone lamp). Both are ADC2, but reading them **worked with the WiFi station active and with ESP-NOW running and sending** (no error; values noisier while the radio sends); the classic ESP32's "ADC2 stops with WiFi" rule did not show on this S2 in these states (connected WiFi not measured) |
| I2C SCL / SDA | GPIO16 (P19) / GPIO15 (P20) | no on-board I2C device; Super:bit (PCA9685 0x40) works here |
| UART TXD / RXD | GPIO43 / GPIO44 | not used by the runtime |
| OLED, accelerometer, microphone | - | not on the board: the blocks stop with `no OLED / accelerometer / microphone on the Web-bit V2` |

## Edge connector (P number -> GPIO)

P0=17 (buzzer), P1=1, P2=2, P3=3, P4=4, P5=5, P6=6, P7=7, P8=8, P9=9, P10=10, P11=11, P12=21, P13=36 (SPI SCK), P14=37
(MISO), P15=35 (MOSI), P16=34 (SS), P19=16 (SCL), P20=15 (SDA). P17 / P18 do not exist.

* **All pins are outputs** except GPIO46 (input only, not on the edge). P3 and P12 work as outputs here, unlike on the iot:bit.
* **Analog input without WiFi trouble (ADC1):** GPIO1..10 = P1..P10. P11 / P12 are ADC2 (blocks refuse them).
* **Touch:** P1..P11 are touch capable. The six touch blocks (P Y T H O N on the iot:bit) read **P1 .. P6** on this board; the
  simulator shows pads labelled P1..P6. The ESP32-S2 touch reading *rises* when a pad is touched (`TOUCH_RISES`).
* Strapping pins of the S2: GPIO0 (BOOT button), 45, 46 - none is on the edge connector.

## LED matrix as the display

`show string` / `show number` scroll red text over the matrix (100 ms per column, like a micro:bit; one character is shown
without scrolling) and the block returns when the text has left the display. `clear screen` clears the matrix. Lower case
letters are shown as capitals (5x5 font `runtime/espbits/_font5.py`, same table in `sim/font5.ts`). The LED blocks address the
pixels: `plot x y color`, `unplot x y` (column / row 0..4), `set LED <0..24>`, `show color`, `set LED brightness`. The matrix
starts at brightness 40 of 255 (full white is painfully bright).

Pixel order: the vendor's "5*5 LED Sequential List" of the BPI-Bit-S2 (https://docs.banana-pi.org/en/BPI-Bit-S2/BananaPi_BPI-Bit-S2)
numbers the strip column by column, starting at the top right and going down (front view, edge connector down):

    20 15 10  5  0
    21 16 11  6  1
    22 17 12  7  2
    23 18 13  8  3
    24 19 14  9  4

The board file sets `MATRIX_ORDER = "cols"`, `MATRIX_FLIP_X = True`, `MATRIX_FLIP_Y = False`; the logical index stays `y * 5 + x`
(blocks, trace, simulator), `led._show()` maps it to the strip position. A test compares the mapping with this table.
**Verified on the board** (2026-12-28, PCB V2.0.1, MicroPython v1.29.0 `ESP32_GENERIC_S2`, camera check of a raw `neopixel` write on
GPIO18, front view, edge connector down): pixel 0 = top right, pixel 4 = bottom right, pixel 20 = top left. Flashing over native USB
works, GPIO18 drives the matrix and the PSRAM is detected (read back on 2026-12-29: the MicroPython heap is about 2 MB, i.e. the PSRAM; flash 4 MB via `esp.flash_size()`). The studio runtime ran on the board (camera check
2026-12-28): the logical corners, the letter F and a scrolling `HELLO` appear upright. The tone call returned without error (sound not
checked); buttons, touch, buzzer and light sensors were then verified with a person (2026-12-29): buttons A, B and A+B; touch P1..P6 (idle about 11000, touched 14000 to 54000, the reading rises); buzzer heard, sweep 500 to 4000 Hz; light level as in the table. The ESP32-S2 build has no `os.dupterm` slot 1 (`invalid dupterm
index`); the console tee uses the empty slot 0 there (the native USB console is separate), so ESP-NOW / MQTT upload can start. Further data from the vendor: the chip is an ESP32-S2FN4R2 (4 MB flash, 2 MB
PSRAM), and the single mono LED is on GPIO0 (BOOT strapping pin; not used by the runtime).

## Flashing and upload

The S2 appears as an Espressif USB device (vendor id 0x303A). To flash: hold BOOT, tap RST, release BOOT (ROM bootloader),
press **Flash firmware**; afterwards tap RST (the port may re-enumerate, choose it again). The upload and console use the
MicroPython USB serial port; the DTR/RTS auto-reset of the CH9102 boards does not exist here, press RST if a hard reset is needed.

## USB and the restart (0.7.6)

The Web-bit V2's USB port is part of the ESP32-S2, so it disappears while the board restarts after an upload. The editor notices
that the port died, waits up to 12 s for the same board in the list of ports the browser already allowed (no new permission
dialog), reopens it and attaches the console again; the next upload in the same page works.

The browser only reports the USB vendor / product id of a port, not which physical board it is, so the editor is careful:
the old port object is always accepted; a different object with the same ids is accepted only if no second board with these ids
was ever seen since the port was chosen (counted when it was chosen, on every browser connect event and on every poll) and it
stays the only one for 0.8 s. In every other case, and when the board does not come back, the console says so and the next
Download asks which port to use. A second board with the same ids that is plugged in only while the first one is away cannot be
told from the first one coming back; that case is not detectable from the browser's information. Disconnect, setting up a radio
stick and choosing another port cancel the wait; a port opened in the meantime is closed again. Boards with a USB-serial chip
behave as before. The two-boards-with-the-same-id cases are unit tests (`test/webserial/portreturn.test.js`) only: just one
Web-bit V2 was available on the bench.
