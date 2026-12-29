# iot:bit

![iot:bit](../static/boards/iotbit.jpg)

Emakefun iot:bit: ESP32 board in the shape of a micro:bit with a 0.96" OLED, three RGB LEDs, buzzer, light and sound sensor, motion
sensor and six touch pads. It is the default board of the editor and the board the runtime was developed on.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-D0WD-V3, 2 cores, up to 240 MHz | read from the board |
| RAM | 520 KB SRAM | data sheet of the chip |
| Free heap for programs | 126 KB with the ESPBlocks runtime loaded (161 KB without) | measured, `gc.mem_free()` after `gc.collect()` |
| Flash | 8 MB | read from the board |
| PSRAM | none | read from the board |
| Wireless | WiFi 2.4 GHz, Bluetooth LE, ESP-NOW | chip data |
| USB | CH9102F USB-serial bridge (USB id 1A86:55D4) | photo or board |
| Display | OLED 128x64 (SH1106) and three RGB LEDs | see the pin page |
| Speed score | 100 (all 4 runs gave the same score; iot:bit = 100) | measured 2026-12-29 with MicroPython v1.29.0 (2026-08-24), Generic ESP32 module with ESP32 at 160 MHz (its default clock) |
<!-- END specs -->

## Chip and memory

* ESP32-D0WD-V3 (revision v3.1, read with `esptool flash-id` on 2026-12-29): two Xtensa cores up to 240 MHz, 520 KB SRAM. MicroPython
  runs the program on one core.
* Flash: 8 MB (read from the chip; the photo of the V1.6 back shows a Zetta 25VQ64). The Studio's MicroPython image uses the standard
  ESP32 layout; the rest of the flash is not used.
* PSRAM: none (the MicroPython heap is that of a chip without PSRAM: 161 KB free after boot, 126 KB with the runtime loaded).
* MicroPython starts the CPU at 160 MHz; the speed score is measured at that clock. It equals the Fox:bit's within 0.3 %: same chip, same firmware.

## Wireless

WiFi (2.4 GHz), Bluetooth LE and ESP-NOW. The wireless upload ways need a one-time set-up over the USB cable:
[Bluetooth](../ble-upload.md), [radio stick](../espnow-upload.md), [WiFi / MQTT](../mqtt-upload.md). Analog reads on ADC2 pins do
not work while WiFi is on (the runtime stops the program with a message).

## What is on the board

Sensors and parts (pins and addresses: [pin page](../pins-iotbit.md)):

* OLED 128x64 on I2C 0x3C; the controller is an **SH1106** (confirmed on the bench board, the schematic says SSD1306: the runtime detects it).
* three WS2812 RGB LEDs (GPIO17), buzzer (GPIO16), buttons A / B, six touch pads (P, Y, T, H, O, N)
* light sensor, microphone, QMI8658 motion sensor (I2C 0x6B), a magnetometer that no block uses

## USB and flashing

CH9102F USB-serial bridge (vendor id 0x1A86); the automatic reset works, so the editor's **Flash firmware** needs no button. See
[Getting started](../getting-started.md).

## Verified on hardware

On the bench board (see [hardware-test.md](../hardware-test.md) for the numbered items): chip and flash read out, OLED controller,
runtime, upload over USB, over the radio stick and over WiFi / MQTT. Items that are not mentioned there were not tried on this board.

## More

[Pin map and verification](../pins-iotbit.md) - [Extensions](../extensions.md) - [all boards](README.md)
