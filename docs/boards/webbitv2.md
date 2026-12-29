# Web-bit V2

![Web-bit V2](../static/boards/webbitv2.jpg)

Web-bit V2 (PCB V2.0.1): board in the shape of a micro:bit with an **ESP32-S2** (one core, **no Bluetooth**), a 5x5 RGB LED matrix,
two buttons, buzzer, two light sensors and touch pads. No OLED, no motion sensor, no microphone.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-S2FN4R2, 1 core, up to 240 MHz | not confirmed on the board (module marking / vendor data) |
| RAM | 320 KB SRAM | data sheet of the chip |
| Free heap for programs | not measured | no measurement yet |
| Flash | 4 MB | not confirmed on the board (chip marking / vendor data) |
| PSRAM | 2 MB | not confirmed on the board (vendor data) |
| Wireless | WiFi 2.4 GHz, ESP-NOW | chip data |
| USB | native USB of the ESP32-S2 (USB id 303A:4001 with MicroPython), no USB-serial chip | photo or board |
| Display | 5x5 RGB LED matrix (25 WS2812), no OLED | see the pin page |
| Speed score | not measured | no measurement yet |
<!-- END specs -->

## Chip and memory

* ESP32-S2 (marked ESP32-S2FN4R2 according to the vendor): one Xtensa core up to 240 MHz, 320 KB SRAM, 4 MB flash and 2 MB PSRAM
  inside the chip package. **Marking and vendor data, not read from the board in this documentation** (see the table above).
* PSRAM: whether MicroPython's heap includes the 2 MB depends on the firmware build. The free heap in the table is measured with the
  firmware the editor installs.

## Wireless

WiFi (2.4 GHz) and ESP-NOW. **No Bluetooth**: the Bluetooth upload does not exist for this board; use the cable, a
[radio stick](../espnow-upload.md) or [WiFi / MQTT](../mqtt-upload.md).

## What is on the board

5x5 WS2812 matrix (GPIO18, pixel order column by column from the top right), buttons A (GPIO38) and B (GPIO33), buzzer (GPIO17), two
light sensors (GPIO12 / 13), a thermistor (not used by a block yet), touch P1 .. P6. Pins: [pin page](../pins-webbit-v2.md).

## USB and flashing

Native USB of the ESP32-S2, no USB-serial chip. For the first flash hold BOOT, tap RST and release BOOT; the port appears again
under another name after a reset. Details: [pin page](../pins-webbit-v2.md#flashing-and-upload).

## Verified on hardware

On the bench board: flashing over native USB, the firmware reported PSRAM (its size was not read out), LED matrix (order, text, corners), buttons A, B, A+B,
touch P1 .. P6, buzzer, light level, upload over USB, radio and WiFi / MQTT (see [hardware-test.md](../hardware-test.md), items 28 to
34). The thermistor was not used.

## More

[Pin map and verification](../pins-webbit-v2.md) - [Extensions](../extensions.md) - [all boards](README.md)
