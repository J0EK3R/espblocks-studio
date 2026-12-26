# Open points

* Hardware: nothing verified on a real board, see `docs/hardware-test.md` and `docs/pins-iotbit.md`.
* OLED controller (SSD1306 vs SH1106), IMU register init, gesture signs, touch thresholds are unverified.
* P12 is not routed on the iot:bit: Super:bit RGB needs another pin.
* Matrix-bit and Web-bit V2 are hidden stubs: pin tables are missing.
* `runtime/espbits/pins.py` (edge pin API: digital/analog/servo/i2c) is not implemented yet (Phase 2).
* Phase 2/3: Super:bit extension, external NeoPixel, WLAN / MQTT, flashing MicroPython from the page.
* Melody tables are simplified; string/array methods that MicroPython lacks are rejected by the linter.
* The PXT board chooser dialog is not covered by a test.
* Sporadic PXT start-up race: the simulator can stay in "Starting" if the project is edited before the first
  start finished; the e2e test waits for it.
