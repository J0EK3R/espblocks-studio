# ESPBlocks Studio

A block editor for ESP32 boards (iot:bit, Matrix-bit, Web-bit V2, Fox:bit), built as an own PXT target. Blocks or JavaScript/Python run on
the board as MicroPython; the program is uploaded straight from the browser over Web Serial (Chrome / Edge) or, on Android tablets, WebUSB (Chrome).
Includes a simulator for each board.

Live: https://j0ek3r.github.io/espblocks-studio/

## Features

* Blocks, JavaScript and Python editors, simulator that follows the chosen board
* Boards (**Board** button, or **Device** menu on small screens): iot:bit (default, ESP32), Matrix-bit (ESP32, mPython compatible, pins assumed) and
  Web-bit V2 (ESP32-S2, 5x5 LED matrix instead of the OLED, pins from the vendor table) and Fox:bit (ESP32, 7x5 LED matrix, pins from the
  vendor documents, unverified); only the iot:bit pin map is read from its schematic
* Display (OLED), RGB LEDs, buttons, touch pads, buzzer and melodies, light, sound and motion sensors
* Extensions: Super:bit (motors, servos, steppers), external NeoPixel strips, WiFi / MQTT, edge pins
* Browser firmware flasher (MicroPython, optional flash backup), one-click upload and console over Web Serial, optional wireless upload over Bluetooth LE (PIN protected, iot:bit / Matrix-bit) over an ESP-NOW radio stick or over WiFi and an MQTT broker (both encrypted end to end, all boards), Radio blocks, ZIP download as fallback

## Use

Open the page in Chrome or Edge, press **Flash firmware** once to install MicroPython on the board, then build a
program and press Download (see `docs/getting-started.md`).

## Develop

`npm install`, `npm run build`, `npm run serve` (http://localhost:8123), `npm test` (order: `npm run build`, then `npm test`, then `npm run build:pages`; pages replaces `built/`, so run `npm run build` again before the tests). See `docs/versions.md` for the
pinned tools; tests need Python with pytest, the MicroPython unix port (`MICROPYTHON`) and Chromium libraries.

## Documents

[Getting started](docs/getting-started.md) - [Bluetooth upload](docs/ble-upload.md) ([protocol](docs/ble-protocol.md)) - [Radio stick upload](docs/espnow-upload.md) ([secure channel](docs/secure-channel.md), [stick protocol](docs/espnow-bridge-protocol.md), [add a transport](docs/how-to-add-a-transport.md)) - [WiFi / MQTT upload](docs/mqtt-upload.md) ([own broker](docs/broker-setup.md)) - [Device list and upload to several boards](docs/devices.md) - [Radio blocks](docs/radio.md) - [Projects in a GitHub repository](docs/git-storage.md) - [Architecture](docs/architecture.md) - [Extensions](docs/extensions.md) - [Boards](docs/boards/README.md) (chip, memory, speed score) - Pins: [iot:bit](docs/pins-iotbit.md), [Matrix-bit](docs/pins-matrixbit.md), [Web-bit V2](docs/pins-webbit-v2.md), [Fox:bit](docs/pins-foxbit.md) - [Python API](docs/python-api.md) -
[Hardware test](docs/hardware-test.md) - [Open points](OPEN-POINTS.md) - [Third party](THIRD_PARTY.md)

MIT licence.
