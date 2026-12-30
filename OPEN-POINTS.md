# Open points

* Prominent device list (task 233): the project chip lives next to the old `Target: ... x` chip (it still clears the target on click); merge them
  later if the header is too full. Hardware: not tried with real Bluetooth / radio boards (badge states are checked with a seeded list).
  "Set up" for WiFi is derived from "seen with the current settings", never read from the board.

* Device list, later (review round 1 of task 224): a captured valid "online" presence message of a board can be replayed (shows
  online, the upload then fails at the handshake); presence sweeps after a short 2.5 s scan can mark slow boards offline; stale
  boards of an old access code are never pruned (cap 200); the Devices panel "Select all online" ticks boards of other types
  (the board-type confirm comes at Download); the registry of two tabs is merged per entry but not live; the restart effect over
  WiFi is not proven (idea: uptime in the presence body).

* Device list (task 224): hardware-checked over WiFi only (3 boards, `docs/devices.md`). Not run on real boards: Bluetooth and radio entries in the
  list, the USB badge (a port is only tied to a board after one USB connection), multi-upload with Bluetooth / USB gestures, a board
  unplugged mid-upload. Fox:bit with Bluetooth enabled cannot start WiFi (out of memory): needs a decision (warn in the dialogs, or
  stop BLE while WiFi runs). The Devices panel scans WiFi and radio on Refresh only.

* Hardware: nothing verified on a real board, see `docs/hardware-test.md` and `docs/pins-iotbit.md`.
* OLED controller: the iot:bit of the test board is an SH1106 (confirmed by the board, not by the schematic, 2026-12-29); the Matrix-bit uses read-back detection (unverified on a Matrix-bit, the SSD1306 fallback is unverified because no board with that chip was at hand). IMU register init, touch thresholds are unverified. IMU axis mapping of the iot:bit V1.6 and the
  Matrix-bit V2.00 (`IMU_AXES` / `IMU_SIGN`, QMI8658 on both) is derived from the board photos (pin 1 dot, datasheet frame) and
  consistent with the Fox:bit silkscreen, but untested on running boards (`docs/hardware-test.md` 9 and 37).
* P12 is not routed on the iot:bit: Super:bit RGB needs another pin.
* Phase 2 (Super:bit, external NeoPixel, WiFi / MQTT, edge pins) is implemented but nothing ran on real hardware: `docs/hardware-test.md` items 13-21.
* Phase 3 boards: Matrix-bit (GPIO numbers assumed from the iot:bit / mPython design; photo of the V2.00 shows QMI8658 and MMC5983MA, OLED
  controller still unknown, probed at run time) and Web-bit V2 (vendor GPIO table; LED matrix pixel order is the vendor's column order from the top right (confirmed by a raw neopixel write 2026-12-28, studio runtime ran: corners, F and HELLO upright); ADC2 light
  sensors, touch threshold, native-USB flashing are unverified): `docs/pins-matrixbit.md`, `docs/pins-webbit-v2.md`,
  `docs/hardware-test.md` 28-40.
* Fox:bit (Keyestudio FB0001): supported but unverified (`docs/pins-foxbit.md`, `docs/hardware-test.md` F1..F20). Open on hardware: IMU
  axis signs (derived `(-1, -1, -1)`, F8) and address check (photo shows 0x6B), LED matrix pixel order and red / green order, current limit `LED_MAX_SUM`, touch readings, P0-high-at-reset,
  CH340 auto reset, free heap with BLE; board photos are done (module ESP32-WROOM-32E "MGN4", chip type per manual conflicts: `flash_id`). Not supported yet: AHT20, SD card, supply-current sensor (no
  blocks). Backup size hint in the flasher dialog still says "The iot:bit has 8 MB". The Web-bit V2 `light_level()` (ADC2) has no WiFi message yet.
* The browser flasher (ESP32 and ESP32-S2 images) is implemented but untested on a real chip (`docs/hardware-test.md` 22-27); the standard 4 MB image leaves 4 MB of the 8 MB iot:bit flash unused.
* Board support: blocks a board lacks (OLED / accelerometer / microphone on the Web-bit V2, LED matrix blocks on the others)
  stay visible in the toolbox and stop the program with a message (PXT cannot hide blocks per variant). The chosen board is a
  browser-wide setting; projects made before the board chooser have no `hw` dependency and keep the iot:bit simulator.
* Web-bit V2: thermistor has no block, no `show leds` image block (use `plot x y`), lower case text is shown as capitals,
  the six touch blocks use P1..P6. Matrix-bit: the magnetometer is not used.
* Super:bit: no RGB LEDs / RGB module (P12 only on the iot:bit missing; the Fox:bit routes P12 and has no RGB module block either), no DHT11 / IR / PIR / rocker / melodies; stepper coil order and servo stop points are ported unverified; ultrasonic only works on ports P1 P2 and P0 P3 of the iot:bit.
* MQTT: no TLS, no user name / password, QoS 0 only; HTTP get is plain HTTP only; `pins.i2c` (generic I2C blocks) is not provided.
* Network messages are handled by the event pump, so incoming MQTT messages wait until the start blocks have finished; a reconnect attempt blocks the pump for up to 3 s.
* Melody tables are simplified; string/array methods that MicroPython lacks are rejected by the linter.
* Sporadic PXT start-up race: the simulator can stay in "Starting" if the project is edited before the first
  start finished; the e2e test waits for it.
* Bluetooth upload (task 203, `docs/ble-upload.md`) is implemented and tested against a fake device only, nothing ran on a real
  board (`docs/hardware-test.md` 41-53): RAM with Bluetooth on (decision gate for `MAX_WORKERS`), real MTU / upload time,
  `os.dupterm` console, Chrome on Windows / Android / Linux.
* Bluetooth: no encryption (PIN challenge-response only), 6 digit PIN, stored in localStorage; the user program cannot use
  Bluetooth itself; a stalled connected link keeps its `.part` file until the next frame; runtime ships as source (about 22 KB
  compiled at boot, `.mpy` is a later optimisation); Bluetooth is not available on the Web-bit V2 (ESP32-S2) or in Firefox / Safari.

## Review findings task 202 phase 1 (non-blocking; the first two were fixed in phase 2)
* Generated pxt-core doc pages (`docs/*.html`) still contain disabled ApplicationInsights code and microsoft/pxt links; the audit test skips `/docs/` and `/docfiles/`.
* CI and Pages workflows: verify the first runs on GitHub (MicroPython build step, `npm ci`).

## Review findings task 202 phase 2 (non-blocking)
* e2e "extensions" flake: the PXT pageerror `Cannot read properties of null (reading 'config')` is now filtered in the e2e tests (fixed).
* `mqtt.poll` reconnects under the lock on the pump thread: with an unreachable broker events can stall up to ~3 s every 5 s.
* NeoPixel write holds `bus_lock`, so I2C users wait during LED writes - document it.

## Review findings task 202 flasher (non-blocking)
* Notice texts of the bundled esptool stub, pako and atob-lite are named in THIRD_PARTY.md but not shipped.
* The `/Sync/` error regex is broad and may mislabel unrelated errors.

## Review findings task 202 boards (non-blocking)
* Old projects without the `hw` dependency: simulator shows iot:bit while upload uses the remembered board - show a notification in `downloadFlow` (extension.ts ~158).
* Web-bit V2: `light_level()` (ADC2) raises a raw OSError while WiFi is active - give a clear message in `_adc_level` (input.py).
* Running `npm test` after `npm run build:pages` without a fresh `npm run build` fails conformance ("pxsim is not defined") - document the order build -> test -> pages.

## Review findings task 203 BLE upload (non-blocking)
* Console frames from program threads may interleave with multi-piece replies - add a `_thread` lock around `_notify`.
* The 30 s transfer timeout is only checked on the next frame; adjust the TIMEOUT_MS comment or add a timer.
* `os.dupterm` tee: slot 1, or an empty slot 0 where slot 1 is refused (ESP32-S2, seen on the Web-bit V2: slot 0 stream captures `print`, USB console unaffected); never blocks a transport. Still unverified on other boards - hardware test: "USB REPL still works with BLE on" + MAX_WORKERS gate.
* Eavesdroppers can brute-force a short PIN offline (salt + HMAC visible) - document, recommend longer PINs.
* `_notify_piece` can block up to 200 ms per piece and stall a fast-printing program on a bad link.

## Task 204 part A (ESP-NOW upload, Radio blocks, transport framework)
* Nothing ran on real hardware: items 54-66 of `docs/hardware-test.md`; RAM numbers are a gate (D6).
* ESP-NOW service thread and soft reboot (measured 2026-12-28 on the iot:bit, fixed in 0.7.2 by stopping the thread on Ctrl-C, docs/espnow-upload.md): the Web-bit V2
  (flash erased and reflashed) did 20 of 20 USB sessions with restart without a hang. The two hangs of the old board were not reproduced; cause unknown.
* ESP-NOW upload reliability (docs/espnow-upload.md, "Radio measurements"): causes found and fixed in 0.7.4 (the editor opened the stick's hop channel instead of the
  beacon's channel; unanswered requests are repeated and answered from a board cache). Bench, real editor: 20 of 20 in a row (iot:bit stick, Web-bit V2 target), roles swapped 8 of 10
  (one lost FINISH reply, then the stale session: fixed in 0.7.5, docs/espnow-upload.md). Not measured: distance, other WiFi load, the origin of one channel reading of 142 seen once in an unverified beacon (the board now ignores
  values outside 1..14).
* A cut during the DATA phase can leave a stale `program.py.part` when the board is reset before its 30 s idle timeout; nothing reads it, the next transfer of that file overwrites it (hardware-test 66i).
* Web-bit V2 over USB: the editor takes the port back after the board's restart without a dialog (0.7.6, hardware-test 66k). With two boards of the same USB id it only accepts the old port object, otherwise it asks; a second such board that appears only while the first is away looks like the first one coming back (not detectable with the browser's information; a board-unique id over the REPL would need to stop the running program, not built). Two equal boards and WebUSB on Android are unit-tested only.
* A lost USB connection of the stick ends a running link with a clear message and the next upload in the same page opens the stick again (5 of 5 on the bench, hardware-test 66g).
* Unverified API behaviour: `sta.config(channel=)` with WiFi active, ESP-NOW from the service thread, stick stdin/stdout in binary mode.
* The access code lives in localStorage (as the BLE PIN); a pairing string is the only way to move it between browsers.
* Pure Python AES is slow; pre-compiled `.mpy` or `cryptolib` would help (measure first, item 62).
* Radio blocks are unencrypted broadcast by design; packets are limited to 250 bytes.
* Part B (WiFi / MQTT upload) is not started; the framework and secure channel are ready for it.
* e2e tests need a fresh `npm run build` after `npm run build:pages` (pages wipes `built/`): order is build -> test -> pages.

## Review findings task 204 part A (non-blocking)
* `_bridge.run()`: `SerialIO()` and `Bridge()` are created before the `try`; an exception in between would leave `kbd_intr` disabled (practically impossible).
* `_enowcore.Core.poll/take` called from irq, runner and main thread without a lock (commented, low risk).

## Task 204 part B (MQTT relay upload)
* Nothing ran on real hardware (items 67-77 of `docs/hardware-test.md`): WiFi join, broker reconnect, RAM numbers, AES speed.
* The board talks plain TCP to the broker; presence, topic names and sizes are visible to the broker operator (documented).
* The offline last will is not authenticated: anybody who can publish can hide a board or flood it (denial of service only).
* `_umqtt.Client.connect()` blocks the service thread up to the 3 s socket timeout while the broker is unreachable (back-off limits it).
* A second editor sees "in use" for up to 30 s after a crashed editor session (shared with ESP-NOW).
* The WiFi password lives in `/mqtt.json` on the board (readable over USB / REPL); flash encryption is not used.
* Live test: `npm run test:live-mqtt` passed once against `broker.hivemq.com` (public broker, not part of `npm test`).
* Home Assistant Mosquitto websockets configuration in `docs/broker-setup.md` is written from the app documentation, not tried.
* DNS lookup of a broker name is still blocking and has no timeout of its own (the TCP connect is limited to 2 s and not tried while BLE / ESP-NOW has a session); use an IP address on the board if needed.
* Retained `hello` overwrite, old presence replay and client id takeover on public brokers cannot be prevented (documented in `docs/mqtt-upload.md`).
* The refused-subscription error of the board is only printed on its console (no status channel to the editor while it is not connected); the editor shows the refusal of its own subscriptions.
* Android over WebUSB (task 210): the CH340 / CDC-ACM drivers are tested against fake USB devices and the esptool-js `Transport` only; nothing ran
  on a real tablet and board (`docs/hardware-test.md` 78-85). Open: CH340 byte loss above 230400 baud with Android's USB stack, whether
  the ESP32-S2 native USB needs the manual BOOT reset, a CP210x / FTDI driver (not planned), Chrome 148+ with Android 17 would also offer
  Web Serial (WebUSB is preferred on Android anyway). Dialog buttons are 40 px on touch screens.
