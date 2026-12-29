# iot:bit pin map and verification

Board overview with chip, memory and speed score: [iot:bit](boards/iotbit.md).

Sources: the vendor pin map picture (not committed, 5 MB) and the schematic V1.6 (task reference material).
"Confirmed" means: read from the pin map and the schematic. Nothing here is verified on real hardware yet
(see `docs/hardware-test.md`).

## On-board peripherals

| Function | GPIO / address | Status |
| --- | --- | --- |
| I2C SDA / SCL | GPIO23 (P20) / GPIO22 (P19) | confirmed |
| OLED | I2C 0x3C, **SH1106** (2 column offset, 132 column RAM) | confirmed by the board (2026-12-29): its RAM can be read back over I2C, and with SSD1306 addressing a lit column stayed at the right edge. The schematic says SSD1306, so the table uses `OLED_CONTROLLER = "auto"`: at init the runtime writes three bytes, reads them back over I2C (only an SH1106 can be read) and zeroes them again; any doubt gives SSD1306. An iot:bit revision with an SSD1306 is therefore handled; only a clone that returns the bytes although it is an SSD1306 would be taken for an SH1106 (picture 2 pixels too far right) - not seen. Detected as SH1106 in 20 of 20 starts on the test board |
| IMU QMI8658C | I2C 0x6B | chip type confirmed by schematic and by the photo of the V1.6 back (marking 8658); register init values written from memory, unverified |
| Magnetometer MMC5603NJ | I2C 0x30 | confirmed, unused |
| Unknown device | I2C 0x7E | unknown, ignored |
| WS2812 x3 (RGB) | GPIO17 (P7 "PIXELS") | confirmed |
| Buzzer (NPN driven) | GPIO16 (P6 "BUZZ") | confirmed |
| Button A / B (active low) | GPIO0 (P5) / GPIO2 (P11) | confirmed; GPIO0 is a strapping pin (boot), B is held at boot for safe mode |
| Light sensor ALS-PT19 | GPIO39 (P4) | confirmed, ADC polarity unverified |
| Microphone / sound | GPIO36 (P10, input only) | confirmed, level scaling unverified |
| Touch P / Y / T / H / O / N | GPIO27 / 14 / 12 / 13 / 15 / 4 | confirmed; thresholds (idle * 0.7) unverified; GPIO12 is a strapping pin |

## Chips seen on the photo of the V1.6 back

ESP32-D0WD-V3 (dual core, no PSRAM chip visible), Zetta 25VQ64 flash (8 MB), QMI8658 (marking 8658), a very small compass chip
next to it, CH9102F USB bridge. Read from the running board with `esptool flash-id` on 2026-12-29: **ESP32-D0WD-V3 (revision v3.1), 8 MB flash**
(`esp.flash_size()` = 8388608), no PSRAM (heap 161 KB after boot); the other chips are only seen on the photo.

## IMU axis mapping

On the photo (back side, edge connector at the left) the QMI8658 sits with the pin 1 dot top left and the marking reading
downwards. With the datasheet frame (pin 1 top left in the top view: X right, Y up, Z out of the top) the chip axes are
therefore X = away from the edge connector (logo side), Y = towards the GND end of the edge connector (right when seen from the
front), Z = out of the back. At rest the axis that points up reads +1 g, so our convention (flat front up z = +1000, logo up
y = +1000, tilt right x = +1000) needs `x = -rawY, y = +rawX, z = -rawZ`: `IMU_AXES = (1, 0, 2)`, `IMU_SIGN = (-1, 1, -1)` in
`runtime/espbits/boards/iotbit.py`. Status: **derived from the photo, not yet tested on the running board** (`docs/hardware-test.md`
item 9). The Fox:bit prints the axes on its silkscreen with the chip turned by 90 degrees the other way; that agrees with the same
datasheet frame (see `docs/pins-foxbit.md`).

## Edge connector (micro:bit style names)

P0=33, P1=32, P2=35, P3=34, P4=39, P5=0, P6=16, P7=17, P8=26, P9=25, P10=36, P11=2, P13=18, P14=19,
P15=21, P16=5, P19=22, P20=23, P23=27, P24=14, P25=12, P26=13, P27=15, P28=4.

**P12 is not connected on the iot:bit** ("no P12"). Add-ons that expect P12 (Super:bit RGB) need an
alternative pin, see `OPEN-POINTS.md`.

## Flashing

DTR/RTS are wired to IO0/EN through the auto-program circuit of the CH9102F USB bridge (vendor id 0x1A86), so
`esptool` and the Web Serial reset work without pressing buttons. 8 MB flash.

## Pin safety rules of the edge pin API

`espbits.pins.resolve()` applies these rules (tables `INPUT_ONLY`, `STRAPPING`, `RESERVED` in
`runtime/espbits/boards/iotbit.py`, mirrored in `sim/ext.ts`): outputs are refused on input-only GPIO34..39 (P2, P3,
P4, P10), on strapping pins GPIO0/2/12/15 (P5, P11, P25, P27) and on pins the board uses (P6 buzzer, P7 LEDs, P19/P20 I2C,
buttons, light sensor, microphone); P12 is not routed. Buttons, light sensor and microphone may be read. Details in
`docs/extensions.md`.
