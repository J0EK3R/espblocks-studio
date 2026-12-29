# Fox:bit

![Fox:bit](../static/boards/foxbit.jpg)

Keyestudio Fox:bit (FB0001): ESP32 board in the shape of a micro:bit with a 7x5 RGB LED matrix (35 WS2812), buzzer, light sensor,
microphone, motion sensor, touch pad and a temperature / humidity sensor. It has **no OLED**.

<!-- BEGIN specs -->
| Item | Value | How sure |
| --- | --- | --- |
| Chip | ESP32-D0WD-V3, 2 cores, up to 240 MHz | read from the board |
| RAM | 520 KB SRAM | data sheet of the chip |
| Free heap for programs | 126 KB with the ESPBlocks runtime loaded (161 KB without) | measured, `gc.mem_free()` after `gc.collect()` |
| Flash | 4 MB | read from the board |
| PSRAM | none | read from the board |
| Wireless | WiFi 2.4 GHz, Bluetooth LE, ESP-NOW | chip data |
| USB | CH340 USB-serial bridge (USB id 1A86:7523) | photo or board |
| Display | 7x5 RGB LED matrix (35 WS2812), no OLED | see the pin page |
| Speed score | 100 (all 4 runs gave the same score; iot:bit = 100) | measured 2026-12-29 with MicroPython v1.29.0 (2026-08-24), Generic ESP32 module with ESP32 at 160 MHz (its default clock) |
<!-- END specs -->

## Chip and memory

* The module is an ESP32-WROOM-32E ("MGN4" on the photo); `esptool flash-id` (2026-12-29) reports an **ESP32-D0WD-V3**
  (revision v3.1), two cores up to 240 MHz, 520 KB SRAM. The vendor manual says ESP32-D0WDQ6; the board says otherwise.
* Flash: 4 MB (read from the chip).
* PSRAM: none (no PSRAM listed by `esptool`, and the MicroPython heap is that of a chip without PSRAM: 161 KB free after boot, 126 KB with the runtime loaded).
* MicroPython starts the CPU at 160 MHz; the speed score is measured at that clock (same as the iot:bit within 0.3 %: same chip, same firmware).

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

**Radio and memory (measured 2026-12-29, [`runtime/bench/bench.py`](../../runtime/bench/bench.py) mode `mem_radio`, MicroPython v1.29.0, two runs).**
The WiFi and Bluetooth drivers allocate from the ESP-IDF heap, not from MicroPython's. Free memory right after switching the interface
on (WiFi = station interface only, no network joined; Bluetooth = `bluetooth.BLE().active(True)`; no program running, runtime not loaded):

| State | Free MicroPython heap | Free IDF heap | Largest free IDF block |
| --- | --- | --- | --- |
| nothing active (after a reset) | 154 KB | 138 KB | 108 KB |
| WiFi | 134 KB | 90 to 105 KB | 88 KB |
| Bluetooth | 105 KB | 61 KB | 60 KB |
| WiFi and Bluetooth (either order) | 101 KB | 58 KB | 56 KB |

* Nothing failed: both interfaces could be switched on together, in both orders, with no `MemoryError` (also with the runtime
  imported: 71 KB MicroPython heap left with both on, the IDF numbers are the same).
* Bluetooth takes about 49 KB of MicroPython heap and 78 KB of IDF heap; WiFi about 20 KB and 33 to 48 KB.
* After one switch on / off cycle the IDF heap did not return to its start value (138 KB before, 107 KB after), so a board that
  has toggled its radios several times has less room than a freshly reset one.
* **Not reproduced:** the failure seen in the device list work (WiFi cannot start while the board's Bluetooth upload is on, "no
  memory for the WiFi driver") did not show here, because this test starts the interfaces by hand without the runtime's own
  transports and without a joined network. The margin is small though: with both on, the largest free IDF block is 56 KB.
  The MicroPython heap numbers include the benchmark script itself (about 15 KB).

## Verified on hardware

On the bench board (items in [hardware-test.md](../hardware-test.md) and [pin page](../pins-foxbit.md)): chip and flash read out,
firmware and runtime installed (also from an Android tablet over WebUSB), I2C devices 0x38 and 0x6B, LED matrix order and colours,
text, light sensor, microphone and buzzer, acceleration axes, upload over WiFi / MQTT. Not tried: the SD card slot, the current
sensor scale, the touch pads with a finger.

## More

[Pin map and verification](../pins-foxbit.md) - [Extensions](../extensions.md) - [all boards](README.md)
