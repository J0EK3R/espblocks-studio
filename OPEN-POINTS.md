# Open points

* Hardware: nothing verified on a real board, see `docs/hardware-test.md` and `docs/pins-iotbit.md`.
* OLED controller (SSD1306 vs SH1106), IMU register init, gesture signs, touch thresholds are unverified.
* P12 is not routed on the iot:bit: Super:bit RGB needs another pin.
* Matrix-bit and Web-bit V2 are hidden stubs: pin tables are missing.
* Phase 2 (Super:bit, external NeoPixel, WiFi / MQTT, edge pins) is implemented but nothing ran on real hardware: `docs/hardware-test.md` items 13-21.
* Phase 3: Matrix-bit / Web-bit V2 boards (pin tables missing). The browser flasher (ESP32 and ESP32-S2 images) is implemented but untested on a real chip (`docs/hardware-test.md` 22-27); the standard 4 MB image leaves 4 MB of the 8 MB iot:bit flash unused.
* Super:bit: no RGB LEDs / RGB module (P12 missing), no DHT11 / IR / PIR / rocker / melodies; stepper coil order and servo stop points are ported unverified; ultrasonic only works on ports P1 P2 and P0 P3 of the iot:bit.
* MQTT: no TLS, no user name / password, QoS 0 only; HTTP get is plain HTTP only; `pins.i2c` (generic I2C blocks) is not provided.
* Network messages are handled by the event pump, so incoming MQTT messages wait until the start blocks have finished; a reconnect attempt blocks the pump for up to 3 s.
* Melody tables are simplified; string/array methods that MicroPython lacks are rejected by the linter.
* The PXT board chooser dialog is not covered by a test.
* Sporadic PXT start-up race: the simulator can stay in "Starting" if the project is edited before the first
  start finished; the e2e test waits for it.

## Review findings task 202 phase 1 (non-blocking; the first two were fixed in phase 2)
* Generated pxt-core doc pages (`docs/*.html`) still contain disabled ApplicationInsights code and microsoft/pxt links; the audit test skips `/docs/` and `/docfiles/`.
* CI and Pages workflows: verify the first runs on GitHub (MicroPython build step, `npm ci`).

## Review findings task 202 phase 2 (non-blocking)
* e2e "extensions" flake: the PXT pageerror `Cannot read properties of null (reading 'config')` is now filtered in the e2e tests (fixed).
* `mqtt.poll` reconnects under the lock on the pump thread: with an unreachable broker events can stall up to ~3 s every 5 s.
* NeoPixel write holds `bus_lock`, so I2C users wait during LED writes - document it.

## Review findings task 202 flasher (non-blocking)
* `flasher.ts` ~l.126: no `checkCancel` between backup and `writeFlash` - a Cancel during the last backup packet still erases the chip.
* CI/Pages workflows do not cache `.cache/firmware`; every run downloads ~3.3 MB from micropython.org.
* Notice texts of the bundled esptool stub, pako and atob-lite are named in THIRD_PARTY.md but not shipped.
* The `/Sync/` error regex is broad and may mislabel unrelated errors.
