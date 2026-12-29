# Matrix-bit

![Matrix-bit](../static/boards/matrixbit.jpg)

Matrix-bit: ESP32 board in the shape of a micro:bit, built on the mPython reference design (OLED, three RGB LEDs, buzzer, light and
sound sensor, motion sensor, touch pads). **Nobody has run the studio on a Matrix-bit yet**: the pin map is taken over from the iot:bit
and every fact here comes from photos and vendor pictures.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-D0WDQ6-V3, 2 cores, up to 240 MHz | not confirmed on the board (module marking / vendor data) |
| RAM | 520 KB SRAM | data sheet of the chip |
| Free heap for programs | not measured | no measurement yet |
| Flash | 8 MB | not confirmed on the board (chip marking / vendor data) |
| PSRAM | none | not confirmed on the board (none seen on the photos) |
| Wireless | WiFi 2.4 GHz, Bluetooth LE, ESP-NOW | chip data |
| USB | CH9102F USB-serial bridge (photo) | photo or board |
| Display | OLED 128x64 (controller not identified) and three RGB LEDs | see the pin page |
| Speed score | not measured | no measurement yet |
<!-- END specs -->

## Chip and memory

* ESP32-D0WDQ6-V3 as read from the photo of the V2.00 back: two cores up to 240 MHz, 520 KB SRAM. **Not read from a board.**
  The same family as the [iot:bit](iotbit.md), but that is not a measurement: the speed score and the free heap are "not measured".
* Flash: 8 MB (Winbond 25Q64JV on the photo), unverified.
* PSRAM: no PSRAM chip visible on the photo, unverified.

## Wireless

WiFi (2.4 GHz), Bluetooth LE and ESP-NOW, as for any ESP32 with this chip; the upload ways are the same as for the
[iot:bit](iotbit.md): [Bluetooth](../ble-upload.md), [radio stick](../espnow-upload.md), [WiFi / MQTT](../mqtt-upload.md).

## What is on the board

OLED 128x64 (controller not identified, the runtime probes it), three RGB LEDs, buttons A / B, touch pads, light and sound sensor,
QMI8658 motion sensor (marking 8658) and a magnetometer (marking 5983). Pins: [pin page](../pins-matrixbit.md), all of them assumed.

## USB and flashing

CH9102F USB-serial bridge on the photo (vendor id 0x1A86). The flasher cannot be confirmed on this board.

## Verified on hardware

Nothing. The test items 35 to 40 of [hardware-test.md](../hardware-test.md) are open. If you own a Matrix-bit, run the I2C scan of
item 35 and the benchmark described in the [board overview](README.md#how-the-speed-score-is-measured) and report the results.

## More

[Pin map and verification](../pins-matrixbit.md) - [Extensions](../extensions.md) - [all boards](README.md)
