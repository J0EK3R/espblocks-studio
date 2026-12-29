# Extensions: Super:bit, NeoPixel, WiFi / MQTT, pins

The extensions are bundled with the editor but not part of a new project. Add them in the toolbox under
"Advanced" -> "Extensions": `superbit`, `neopixel`, `iot` (WiFi + MQTT) and `pins` (comes with `superbit` and
`neopixel`). Every block has a Python function in `runtime/espbits/<namespace>.py` and a simulator function in
`sim/ext.ts`; `npm run check:api` fails when one of them is missing.

Nothing here has run on real hardware yet: see "Phase 2" in `docs/hardware-test.md`.

## One page per extension

The **Learn more** link of an extension card in the Extensions dialog opens one of these pages (what it is for, boards, blocks, an
example, limits):
[pins](extensions/pins.md) - [superbit](extensions/superbit.md) - [neopixel](extensions/neopixel.md) - [iot (WiFi and MQTT)](extensions/iot.md) -
[radio](extensions/radio.md) - [led](extensions/led.md) - [oled](extensions/oled.md). This page keeps the details of the runtime behaviour.

## Pins (`pins`)

`digital write/read pin`, `analog read pin`, `analog write pin` (1 kHz PWM, 0..1023) and `servo write pin`
(50 Hz, 600 us + 10 us per degree). Pins are the edge connector names P0..P20; the GPIO comes from the board
file of the chosen board (`runtime/espbits/boards/<id>.py`, table `EDGE`; the examples below are the iot:bit, the
Web-bit V2 differs: `docs/pins-webbit-v2.md`). The runtime refuses a pin with a readable error
(`ValueError`, shown in the console) when it

* is not connected on the board (P12 on the iot:bit),
* is used by the board (button A/B, buzzer P6, on-board LEDs P7, I2C P19/P20; the buttons, the light sensor P4
  and the microphone P10 may still be read),
* is input only (GPIO34..39: P2, P3, P4, P10) and a program wants an output,
* is a boot strapping pin (GPIO0, 2, 12, 15) and a program wants an output,
* has no ADC1 channel for `analog read` (ADC2 does not work together with WiFi; the `AnalogPin` list offers P0-P4, P5-P9
  and P10, which of them work depends on the board), or
* is already used by another feature (a second NeoPixel strip on the same pin, ...).

When the program ends, PWM duty is set to 0 and output pins go low.

## Super:bit (`superbit`)

PCA9685 on the shared I2C bus (P19/P20, address 0x40), 50 Hz. The chip is started on the first block that uses
it (software reset, prescale 121, all channels off). Block names follow the Super:bit worksheets; the code and the
numbers are our own port (`workspace/esp32-SuperBit`, same formulas and test vectors).

| Block | Behaviour |
| --- | --- |
| `motor M speed` | -255..255, counts = speed * 16 (255 -> 4080); M1 = channels 8/9, M2 = 10/11, M3 = 12/13, M4 = 14/15 |
| `motor stop`, `motor stop all` | coast; stop all also ends stepper moves |
| `servo S angle`, `servo 270`, `servo 360` | channels 0..7, pulse 600 us + 10 us per degree, counts = pulse * 4096 / 20000 (0 deg = 122, 90 = 307, 180 = 491) |
| `servo off` | no pulses |
| `stepper B turn`, `stepper dual` | 28BYJ-48 on B1 (channels 8..11) / B2 (12..15), 10.24 s per turn; the block waits; B2 is mirrored |
| `ultrasonic distance on port` | HC-SR04 style, trigger on the first and echo on the second pin of the port, cm or -1 |

Limits on the iot:bit:

* A motor and a stepper share channels: `motor` on a channel pair of a running stepper is refused.
* **Sensor ports:** only `P1 P2` and `P0 P3` work for the ultrasonic module. `P4 P6` (light sensor / buzzer),
  `P10 P9` (microphone is input only), `P7 P8` (on-board LEDs) and `P5 P11` (buttons) are refused.
* The Super:bit RGB LEDs on P12 and the RGB module are not offered: **P12 is not connected on the iot:bit**.
* DHT11, IR, PIR, rocker and the melodies of the original library are not part of this version.
* **Hazard:** ESP32 pins are 3.3 V. An HC-SR04 echo is 5 V: use a divider or level shifter. Check the voltage of your
  board's sensor ports before connecting anything.

## NeoPixel (`neopixel`)

`NeoPixel at pin P with N LEDs as GRB|RGB` creates a strip object (1..300 LEDs) on any free output pin. The three
LEDs on the board stay in the LED category. Methods: `show color`, `set pixel color` (buffered), `show`, `clear`
(buffered), `set brightness` (applied by `show`), `show rainbow`, `show gradient`, `shift` and `rotate`
(buffered). Colours are 0xRRGGBB, the colour blocks of the LED extension work (`neopixel` depends on `led`).
All strips are switched off when the program ends. Write power: 300 LEDs at full white need 18 A, use the
brightness block and a separate supply.

## WiFi, HTTP and MQTT (`iot`)

* `connect to WiFi ssid password` waits up to 15 s and returns true on success. The pump re-issues the connect request
  every 5 s while the link is down. **Warning: SSID and password are part of the program text** and are uploaded to the
  board in clear text; do not share such projects.
* `HTTP get` speaks plain HTTP/1.0 (no TLS) and returns at most 4096 characters, or an empty text on failure.
* MQTT 3.1.1, QoS 0, no TLS, no user name / password yet. The client is our own (`runtime/espbits/_umqtt.py`, no
  bundled third-party code). `connect`, `publish`, `on MQTT message topic` (topic filters with `+` and `#` work),
  `last will` (call before connect), `disconnect`. Keep-alive 30 s, reconnect every 5 s with automatic re-subscribe.
* Incoming messages are queued per handler (8 at most) and the handler runs in its own task, one message after the
  other. Like button events they are handled once the start blocks have finished.
* The simulator pretends to be online: `connect` succeeds, `publish` is looped back to the matching `on MQTT message`
  blocks of the same program and everything is written to the console.

Tests: `runtime/tests/test_umqtt.py` (packets), `test_iot.py` (state machine, fake network and broker) and
`runtime/tests/live_mqtt.py` (real broker, run by hand, topic prefix `espblocks/test/`).

## Radio (task 204)

`libs/radio` adds blocks to send and receive numbers, strings and name = value pairs between boards over ESP-NOW broadcast (simulated between simulator windows). See `docs/radio.md`.
