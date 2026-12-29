# Web-bit V2

![Web-bit V2](../static/boards/webbitv2.jpg)

Web-bit V2 (PCB V2.0.1): board in the shape of a micro:bit with an **ESP32-S2** (one core, **no Bluetooth**), a 5x5 RGB LED matrix,
two buttons, buzzer, two light sensors and touch pads. No OLED, no motion sensor, no microphone.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-S2FN4R2, 1 core, up to 240 MHz | ESP32-S2 read from the board (MicroPython: Generic ESP32S2 module with ESP32-S2); the variant ESP32-S2FN4R2 is the marking / vendor data and fits the 4 MB flash and 2 MB PSRAM read from the board |
| RAM | 320 KB SRAM | data sheet of the chip |
| Free heap for programs | 1977 KB with the ESPBlocks runtime loaded (2013 KB without), the heap lives in the PSRAM | measured, `gc.mem_free()` after `gc.collect()` |
| Flash | 4 MB | read from the board |
| PSRAM | 2 MB | read from the board |
| Wireless | WiFi 2.4 GHz, ESP-NOW | chip data |
| USB | native USB of the ESP32-S2 (USB id 303A:4001 with MicroPython), no USB-serial chip | photo or board |
| Display | 5x5 RGB LED matrix (25 WS2812), no OLED | see the pin page |
| Speed score | 89 (all 4 runs gave the same score; iot:bit = 100) | measured 2026-12-29 with MicroPython v1.29.0 (2026-08-24), Generic ESP32S2 module with ESP32-S2 at 160 MHz (its default clock) |
<!-- END specs -->

## Chip and memory

* Read from the board (MicroPython v1.29.0 on 2026-12-29): `Generic ESP32S2 module with ESP32-S2`, `esp.flash_size()` = 4 MB, and a MicroPython
  heap of about 2 MB, which can only be the PSRAM (the S2's internal RAM is 320 KB). So: ESP32-S2, one core, 4 MB flash, 2 MB PSRAM.
* **Not confirmed:** the exact variant name ESP32-S2FN4R2 (marking / vendor data; it fits the flash and PSRAM read from the board) and the
  PSRAM clock. `esptool` was not used: with the native USB it leaves the board in the ROM bootloader until somebody presses RST.
* The CPU runs at 160 MHz after boot (MicroPython's default); the speed score is measured at that clock, like the ESP32 boards.

### The free RAM is not comparable with the ESP32 boards

On the iot:bit and the Fox:bit the MicroPython heap is internal RAM (161 KB free after boot, 126 KB with the runtime). On this board the heap lives in
the **2 MB PSRAM**: 2013 KB free after boot, 1977 KB (1.9 MB) with the runtime loaded (`runtime/bench/heap.py`). It is about 16 times more room,
but PSRAM is slower than internal RAM. The speed score of this board (**89**, iot:bit = 100) includes that effect. Compared with the iot:bit
the integer kernel needs 4 % less time and the method-call kernel 8 % less, the float kernel 6 % more, and the list / dict / string kernel, which
moves the most data, 1.7 times as long. The geometric mean of the four is 89.

Measured on 2026-12-29 (4 speed runs, 4 heap runs; the integer, float and call kernels differ by less than 0.1 % between runs, the collections kernel by up to 2 % between runs and 7 % within one run). WiFi
(station interface) switches on without a memory problem; Bluetooth does not exist on this chip.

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
