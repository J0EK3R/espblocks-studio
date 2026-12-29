# Fox:bit

![Fox:bit](../static/boards/foxbit.jpg)

Keyestudio Fox:bit (FB0001): ESP32 board in the shape of a micro:bit with a 7x5 RGB LED matrix (35 WS2812), buzzer, light sensor,
microphone, motion sensor, touch pad and a temperature / humidity sensor. It has **no OLED**.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-D0WD-V3, 2 cores, up to 240 MHz | read from the board |
| RAM | 520 KB SRAM | data sheet of the chip |
| Free heap for programs | not measured | no measurement yet |
| Flash | 4 MB | read from the board |
| PSRAM | none | read from the board |
| Wireless | WiFi 2.4 GHz, Bluetooth LE, ESP-NOW | chip data |
| USB | CH340 USB-serial bridge (USB id 1A86:7523) | photo or board |
| Display | 7x5 RGB LED matrix (35 WS2812), no OLED | see the pin page |
| Speed score | not measured | no measurement yet |
<!-- END specs -->

## Chip and memory

* The module is an ESP32-WROOM-32E ("MGN4" on the photo); `esptool flash-id` (2026-12-29) reports an **ESP32-D0WD-V3**
  (revision v3.1), two cores up to 240 MHz, 520 KB SRAM. The vendor manual says ESP32-D0WDQ6; the board says otherwise.
* Flash: 4 MB (read from the chip).
* PSRAM: none (no PSRAM listed by `esptool`, and the MicroPython heap is that of a chip without PSRAM).

## Wireless

WiFi (2.4 GHz), Bluetooth LE and ESP-NOW: [Bluetooth upload](../ble-upload.md), [radio stick](../espnow-upload.md),
[WiFi / MQTT](../mqtt-upload.md). Analog reads on ADC2 pins (P0, P1, P3 .. P7, P10 .. P12) fail while WiFi is on.

## What is on the board

7x5 WS2812 matrix (GPIO13; text scrolls, a single character stands still), buttons A / B, touch pad on the logo, buzzer, light sensor,
microphone, current sensor, QMI8658 motion sensor (I2C 0x6B), AHT20 (I2C 0x38, no blocks yet), an SD card slot (no blocks). Pins:
[pin page](../pins-foxbit.md).

## USB and flashing

CH340C USB-serial bridge (vendor id 0x1A86, product 0x7523); the automatic reset works with `esptool` and the editor's flasher.

## Known limits

<!-- MEMORY-LIMITS -->

## Verified on hardware

On the bench board (items in [hardware-test.md](../hardware-test.md) and [pin page](../pins-foxbit.md)): chip and flash read out,
firmware and runtime installed (also from an Android tablet over WebUSB), I2C devices 0x38 and 0x6B, LED matrix order and colours,
text, light sensor, microphone and buzzer, acceleration axes, upload over WiFi / MQTT. Not tried: the SD card slot, the current
sensor scale, the touch pads with a finger.

## More

[Pin map and verification](../pins-foxbit.md) - [Extensions](../extensions.md) - [all boards](README.md)
