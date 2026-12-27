# Third-party components

| Component | Licence | Use |
| --- | --- | --- |
| PXT (pxt-core) | MIT | block editor framework, built into the static site |
| Blockly | Apache-2.0 | part of pxt-core |
| MicroPython | MIT | runs on the board; the 8x8 font in `sim/font.ts` is the MicroPython `petme128` font |
| pxt-common-packages `math.ts` | MIT | vendored in `libs/core/math.ts` |
| esptool-js 0.8.0 (and its bundled esp-flasher-stub, pako, atob-lite: Apache-2.0 OR MIT / MIT AND Zlib / MIT) | Apache-2.0 | browser flasher; `bundle.js` is served unmodified as `vendor/esptool-js.js` with its licence in `vendor/esptool-js.LICENSE` |
| MicroPython firmware `ESP32_GENERIC` and `ESP32_GENERIC_S2` v1.29.0 binaries (MIT, (c) the MicroPython authors, micropython.org) | MIT | hosted unmodified in the site (`firmware/`) and written to the board by the flasher; SHA-256 in `docs/versions.md` |
| Yahboom Super:bit MakeCode drivers (MIT, (c) 2010-2019 Shenzhen Yahboom Tech) | MIT | the motor, servo and stepper formulas of `runtime/espbits/superbit.py` follow our own Arduino port `esp32-SuperBit`, which ports them; no code is copied |

The WebUSB serial drivers (`editor/usbserial/`) are our own code. Their CH340 / CDC-ACM control requests follow the public protocol
descriptions and the MIT licensed usb-serial-for-android (Mike Wakerly and contributors) and the Apache-2.0 esptool-js `WebUSBSerialPort`
as references; no code was copied, no GPL source (Linux `ch341.c`) was used.

The MQTT client (`runtime/espbits/_umqtt.py`) is our own implementation of the MQTT 3.1.1 specification.

## Trademarks

ESPBlocks Studio is an independent project. It is not affiliated with, endorsed by or sponsored by Microsoft,
the BBC micro:bit Educational Foundation, Emakefun or Shenzhen Yahboom Tech. "micro:bit", "MakeCode", "iot:bit" and
"Super:bit" are used only to
describe compatibility with the respective hardware and concepts; the repository ships none of their artwork.
