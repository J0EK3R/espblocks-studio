# Web-bit V2 pin map and verification

Source: the vendor GPIO table and the feature picture (task reference material, `ref/webbit_v2_pin.png`). **Nothing here is
verified on real hardware** (see `docs/hardware-test.md`, items 28-34). The chip is an **ESP32-S2** (not an ESP32): MicroPython
`ESP32_GENERIC_S2`, native USB (no USB-serial chip), the board has a BOOT and a RST button.

Pin table in the runtime: `runtime/espbits/boards/webbitv2.py`; simulator profile: `sim/profiles.ts`.

## On-board peripherals

| Function | GPIO | Status |
| --- | --- | --- |
| 5x5 WS2812 RGB LED matrix | GPIO18 | from the table; pixel order assumed row by row (`y * 5 + x`), **unverified** |
| Button A / B (active low) | GPIO38 / GPIO33 | from the table |
| Buzzer | GPIO17 (= P0, DAC1) | from the table; driven by PWM like the iot:bit buzzer |
| Thermistor | GPIO14 (ADC2) | no block yet |
| Light sensor left / right | GPIO12 / GPIO13 (ADC2) | `light level` = average of both; polarity unverified; ADC2 does not work while WiFi is on |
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

## Flashing and upload

The S2 appears as an Espressif USB device (vendor id 0x303A). To flash: hold BOOT, tap RST, release BOOT (ROM bootloader),
press **Flash firmware**; afterwards tap RST (the port may re-enumerate, choose it again). The upload and console use the
MicroPython USB serial port; the DTR/RTS auto-reset of the CH9102 boards does not exist here, press RST if a hard reset is needed.
