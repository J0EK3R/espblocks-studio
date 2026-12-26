# ESPBlocks Studio

A block editor for ESP32 boards (iot:bit first), built as an own PXT target. Blocks or JavaScript/Python run on
the board as MicroPython; the program is uploaded straight from the browser over Web Serial (Chrome / Edge).
Includes a simulator of the iot:bit.

Live: https://j0ek3r.github.io/espblocks-studio/

## Features

* Blocks, JavaScript and Python editors, iot:bit simulator
* Display (OLED), RGB LEDs, buttons, touch pads, buzzer and melodies, light, sound and motion sensors
* Extensions: Super:bit (motors, servos, steppers), external NeoPixel strips, WiFi / MQTT, edge pins
* Browser firmware flasher (MicroPython, optional flash backup), one-click upload and console over Web Serial, ZIP download as fallback

## Use

Open the page in Chrome or Edge, press **Flash firmware** once to install MicroPython on the board, then build a
program and press Download (see `docs/getting-started.md`).

## Develop

`npm install`, `npm run build`, `npm run serve` (http://localhost:8123), `npm test`. See `docs/versions.md` for the
pinned tools; tests need Python with pytest, the MicroPython unix port (`MICROPYTHON`) and Chromium libraries.

## Documents

[Getting started](docs/getting-started.md) - [Architecture](docs/architecture.md) - [Extensions](docs/extensions.md) - [Pins](docs/pins-iotbit.md) - [Python API](docs/python-api.md) -
[Hardware test](docs/hardware-test.md) - [Open points](OPEN-POINTS.md) - [Third party](THIRD_PARTY.md)

MIT licence.
