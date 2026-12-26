# Third-party components

| Component | Licence | Use |
| --- | --- | --- |
| PXT (pxt-core) | MIT | block editor framework, built into the static site |
| Blockly | Apache-2.0 | part of pxt-core |
| MicroPython | MIT | runs on the board; the 8x8 font in `sim/font.ts` is the MicroPython `petme128` font |
| pxt-common-packages `math.ts` | MIT | vendored in `libs/core/math.ts` |
| esptool-js | Apache-2.0 | planned for a later phase (browser flasher) |
| Yahboom Super:bit MakeCode drivers (MIT, (c) 2010-2019 Shenzhen Yahboom Tech) | MIT | the motor, servo and stepper formulas of `runtime/espbits/superbit.py` follow our own Arduino port `esp32-SuperBit`, which ports them; no code is copied |

The MQTT client (`runtime/espbits/_umqtt.py`) is our own implementation of the MQTT 3.1.1 specification.

## Trademarks

ESPBlocks Studio is an independent project. It is not affiliated with, endorsed by or sponsored by Microsoft,
the BBC micro:bit Educational Foundation, Emakefun or Shenzhen Yahboom Tech. "micro:bit", "MakeCode", "iot:bit" and
"Super:bit" are used only to
describe compatibility with the respective hardware and concepts; the repository ships none of their artwork.
