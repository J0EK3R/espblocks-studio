# Hardware test checklist (iot:bit)

Nothing of the runtime has run on real hardware yet. Please go through this list with one board and report
failures (with the serial console output). Use Chrome or Edge (Web Serial); the Android items are at the end.

1. Flash MicroPython once with the **Flash firmware** button of the editor (see the flasher checks below), or with
   esptool (`write_flash 0x1000 ESP32_GENERIC-...bin`, v1.24 or newer).
2. Open the editor, create a project, click Download, pick the port (CH9102, vendor 0x1A86). The console panel
   must show `Program uploaded.`; a second download must skip the runtime upload (hash unchanged).
3. OLED: text appears. Verified 2026-12-29 on the test board: the chip is an SH1106 (RAM read back over I2C; with SSD1306 addressing a column at the right edge stayed lit and the picture sat 2 pixels left; test frame with corner marks seen on camera). With `sh1106` the whole 132 column RAM is cleared at init, no stray pixels. The iot:bit table says `auto`: 20 of 20 starts (10 after `machine.reset`, 10 after `machine.deepsleep`, the display driven as SSD1306 or SH1106 before) detected the SH1106; the frame with corner marks is complete on the camera picture. A board whose picture is shifted by two columns or garbled has the other chip: set `OLED_CONTROLLER`.
4. Buttons: A, B and A+B events; hold B while resetting: safe mode (no program started).
5. RGB LEDs: `show color`, brightness, rainbow, clear.
6. Buzzer: `play tone`, melodies, `rest`; check the pitch and that it stops with `stop all sounds`.
7. Touch pads P, Y, T, H, O, N: do the events fire on touch and not by themselves (thresholds = idle * 0.7)? Is
   the mapping to the printed pad names right?
8. Light and sound level: does a covered sensor give a low value? Is the polarity right?
9. IMU: acceleration signs, rotation, gestures (shake, tilt left/right, logo up/down). The axis mapping (`IMU_AXES = (1, 0, 2)`,
   `IMU_SIGN = (-1, 1, -1)` in `iotbit.py`) is derived from the photo of the back (V1.6) and untested. Check: flat front up gives
   z = +1000; standing on the edge connector (logo up) gives y = +1000; tilted right (right edge down) gives x = +1000; report every
   axis that has the wrong sign or swapped x / y.
10. I2C scan: expect 0x3C, 0x6B, 0x30 and the unknown 0x7E (ignored).
11. Soak: a program with three `forever` loops and button handlers running 30 minutes without a crash or reset.
12. Reconnect: unplug and plug the board, Download again; stop with Ctrl-C in the console.

## Phase 2 (extensions: see `docs/extensions.md`)

Add the extensions in the editor first (Advanced -> Extensions). Safety: switch the motor supply off while you
wire things, mind the 3.3 V logic level of the ESP32 (a 5 V echo or signal can damage the pin).

13. Pins: `digital write pin P8` to 1 and 0 with an LED + resistor (or a meter) on P8; `digital read pin` on P9 with a
    wire to GND / 3.3 V; `analog read pin P0` on a potentiometer (0, about 512, 1023); `analog write pin P8` dims the
    LED. A forbidden pin (P12, P2 as output, P6, P7, P19, P20) must stop the program with a readable error in the
    console, not crash the board.
14. Super:bit: I2C scan shows 0x40 as well (and 0x3C, 0x6B, 0x30): is the chip there and does the OLED still work?
    `motor M1 speed 100` / `-100` / `motor stop all`: direction right for M1..M4? (M1/M2 and M3/M4 use opposite
    channel order; report a wrong direction.) Motors hum at 50 Hz: normal.
15. Servos: `servo S1 angle` 0 / 90 / 180 (a 180 degree servo should travel the full range), `servo 270`, `servo 360`
    stop point (a continuous servo should stand still at `stop`, report the drift), `servo off` releases it.
16. Stepper (28BYJ-48) on B1 / B2: `turn 360 degrees` takes about 10 s and turns exactly once; negative turns the
    other way; B1 and B2 should turn the same way for the same sign. If the motor only buzzes the coil order is wrong:
    report it. `stepper dual` moves both.
17. Ultrasonic on sensor port `P1 P2` (HC-SR04 with a level shifter or divider on the echo): the value in cm matches a
    ruler within a few cm; no echo gives -1. Ports `P4 P6`, `P7 P8`, `P5 P11`, `P10 P9` must give the error text.
18. NeoPixel strip on P8 (and on another free pin, e.g. P9): `show color`, `rainbow`, `gradient`, `shift`, `rotate`,
    brightness; the first LED is the one next to the data input; if red and green are swapped use the RGB mode. The on-board
    LEDs keep working while the strip runs. With a strip longer than about 30 LEDs: no flicker, buttons still react.
19. WiFi: `connect to WiFi` returns true within 15 s; `IP address` and `signal strength` plausible; switch the access point off
    and on: the board reconnects within about 10 s; `HTTP get http://<your server>/` returns the page text.
20. MQTT against `mosquitto.fritz.box:1883` (or your broker): `connect`, `publish espblocks/test/x`, `on MQTT message
    espblocks/test/#` (publish from a PC with `mosquitto_pub`); last will: unplug the board and watch the topic;
    restart the broker: the board reconnects and receives again. While WiFi and MQTT run, buttons and a `forever` loop
    must stay responsive (a reconnect attempt blocks the event pump for up to 3 s).
21. Phase 2 soak: 30 minutes with a strip animation, MQTT traffic and a servo moving: no reset, no memory error
    (`gc.mem_free()` in the console stays stable).

## Phase 3: browser flasher (docs/getting-started.md)

Use Chrome or Edge. Nothing of the flasher has run against a real chip yet (tests use a scripted esptool-js).

22. Fresh board or one with an old firmware: **Flash firmware** -> *Connect and flash*. Expect the chip line
    `ESP32-D0WD...` and `Flash size: 8MB` in the log, then progress through write and `MicroPython was flashed and verified`.
    Report the exact chip text and the flash size the board reports.
23. After the flash the board restarts into MicroPython (hard reset through the CH9102 lines worked?). If it stays in the
    boot loader, press the reset button once and report it. **Install runtime now** must end with "Runtime installed" and
    "Hello" on the OLED.
24. Backup: tick *Back up first* and flash again. The `.bin` must be exactly 8 MB (8388608 bytes); how long did it take at
    460800 and at 921600 baud? Restore test (optional): `esptool write_flash 0 backup.bin` brings the old state back.
25. Error cases: (a) open the port in another program (or another tab) and press the button: a message about a busy port,
    not a hang; (b) unplug the board during the write: a readable error, the port is released, a retry works after
    replugging; (c) press Cancel during the write: "Cancelled ... may have no firmware", then a new run succeeds;
    (d) without the CH9102 driver (Windows / macOS) no port appears: the dialog text points to the driver.
26a. Web-bit V2 (ESP32-S2): the log must show `ESP32-S2` and `Firmware: MicroPython ESP32_GENERIC_S2`; the S2 has native USB, so the port
    may re-enumerate after the reset (choose it again if the browser lost it) and the BOOT button may be needed (hold BOOT, tap RESET).
26. Own firmware: choose a `.bin` of another MicroPython build (e.g. a custom 8 MB build): it is written and the log says
    "not pinned"; a random file is refused.
27. Does the flasher need the BOOT button on this board (auto reset via DTR/RTS)? Note which baud rates (115200 ... 921600)
    work reliably.

## Phase 3: boards (Web-bit V2, Matrix-bit) - nothing has run on real hardware

Choose the board with the **Board: ...** button in the page header (remembered in the browser). Pin tables:
`docs/pins-webbit-v2.md`, `docs/pins-matrixbit.md`. Report which items fail and the I2C scan / pin findings.

Web-bit V2 (ESP32-S2), pick *Web-bit V2* first:

28. Flash (item 26a), install the runtime. `Hello` scrolls over the LED matrix in red.
29. `show string "HELLO"`, `show number 42`, `clear screen`: readable text, scrolling speed about 100 ms per column. Plot
    `x=0 y=0`, `x=4 y=0`, `x=0 y=4` (edge connector down): top left, top right, bottom left must light, and `set LED 0..24` must
    run row by row. The runtime uses the vendor order (column by column from the top right, `MATRIX_ORDER = "cols"`, flipped X,
    `docs/pins-webbit-v2.md`); that order was confirmed with a raw `neopixel` write on 2026-12-28, but the studio runtime has not
    shown it yet: if the corners or the text are turned or mirrored, correct `boards/webbitv2.py`.
30. (verified 2026-12-29 with a person: A, B, A+B, touch P1..P6, buzzer sweep 500 to 4000 Hz, light level; touch baseline finding below) Buttons A (GPIO38) and B (GPIO33): `on button A pressed` / `B` / `A+B`; hold B while resetting: safe mode text in the console.
31. `play tone`, melody: buzzer on GPIO17 (volume of the PWM drive).
32. `light level`: covering the left / right sensor changes the value in the expected direction (dark = 0?); thermistor not used yet.
33. Touch: `on pad P touched` ... touch the edge fingers P1 .. P6 (P = P1, Y = P2, ...): does it trigger once, without
    touching? The S2 reading rises, the threshold is +30 % over the idle value (`TOUCH_RISES`).
34. Blocks without a part (OLED text, `acceleration`, `sound level`, `on shake`) must stop the program with a message like
    `no OLED on the Web-bit V2`. Edge pins: `digital write P3` and `P12` work as outputs, P0 is refused (buzzer).

Matrix-bit (ESP32, mPython compatible), pick *Matrix-bit*:

35. First run an I2C scan on the board (REPL: `import machine; print([hex(a) for a in machine.I2C(0, sda=machine.Pin(23), scl=machine.Pin(22)).scan()])`)
    and report the addresses (OLED, accelerometer, magnetometer).
36. `show string`: does the OLED show text (SSD1306 assumed)? If the picture is shifted by two pixels or garbled it is an
    SH1106 (the Matrix-bit table says `OLED_CONTROLLER = "auto"`: it reads the RAM back, SH1106 yes, SSD1306 no, and falls back to SSD1306; unverified on a Matrix-bit).
37. Accelerometer: the photo shows a QMI8658 (marking 8658), probed at 0x6B / 0x6A before the MSA300. Same checks as item 9 (flat front up
    z = +1000, logo up y = +1000, tilt right x = +1000; mapping `IMU_AXES` / `IMU_SIGN` of the QMI8658 in `matrixbit.py` is derived from
    the photo, untested); `on shake` fires; with a missing / unknown chip the value stays 0 / 0 / 1000 (no error). Report which
    address answered (and whether an MSA300 answered instead on your revision).
38. Buttons A (P5 / GPIO0) and B (P11 / GPIO2), buzzer GPIO16, RGB LEDs (three? GPIO17), light and sound sensors, touch pads
    P Y T H O N: as on the iot:bit (items 1-12), the GPIOs are only assumed.
39. Edge pins: `digital write P8`, `servo write P13` etc. behave as on the iot:bit; P12 is refused (not connected).
40. Flash (items 22-27) on this board: report the chip name and flash size.

## Phase 4: wireless upload over Bluetooth (docs/ble-upload.md)

Nothing of the Bluetooth upload has run on a real board yet: tests use a fake Web Bluetooth device backed by the real
protocol session. iot:bit or Matrix-bit, Chrome or Edge. Record the numbers asked for.

41. Enable over USB: **Bluetooth** -> *Enable over USB (new PIN)*. The console shows the runtime install, a PIN appears and the
    board restarts. In the REPL (`import gc; gc.collect(); gc.mem_free()`) note the free heap with Bluetooth on and, for
    comparison, after *Disable over USB* (item 49).
42. Unplug USB (use a power bank): a Bluetooth scanner app (nRF Connect) shows `ESPBlocks-XXXX` with a 128-bit service
    `e5b10000-...`. It survives a reset and re-advertises after a disconnect (connect from the phone and disconnect).
43. Windows 11 Chrome: **Download** -> *Bluetooth* -> device chooser lists the board -> PIN -> upload works, the board restarts
    and the program runs, the console reconnects (`Bluetooth: ESPBlocks-XXXX (running)`). Repeat on Android Chrome.
44. Wrong PIN: the dialog says it was not accepted; 5 wrong PINs give "Too many wrong PINs", then wait 60 s.
45. Time the first upload (runtime + program) and a program-only upload; note the MTU if your scanner shows it. Chrome should
    negotiate a large MTU; if it stays at 23 the upload is slow (about 1 minute for the runtime) but must still work.
46. Upload while a program with 8 `forever` / event tasks is running: it stops, the new program starts after the restart.
47. Pull the power in the middle of a runtime upload, power up and upload again: the board boots the old state (or the
    runtime upload repeats), no `.part` file or half runtime is left (`os.listdir('/lib/espbits')`).
48. Console over Bluetooth: `show string` plus `print` blocks appear in the console panel; **Stop** stops the program,
    **Reset** restarts the board and the console comes back.
49. Safe mode: hold B while resetting: the program does not start, but a Bluetooth upload still works. *Disable over USB*
    removes `/ble.json`: the board no longer advertises.
50. Memory: `gc.mem_free()` with Bluetooth on and idle, with Bluetooth on and a program with 8 workers, and with WiFi + MQTT
    running together with Bluetooth. If a `MemoryError` shows up lower `_sched.MAX_WORKERS` to 6 when `/ble.json` is enabled
    (decision gate, `docs/decisions.md` D5) and report the numbers.
51. WiFi and Bluetooth together: an MQTT program stays connected while you upload over Bluetooth.
52. Linux Chrome without the flag shows the `chrome://flags/#enable-web-bluetooth` hint (no flag hint on Windows, macOS, Android); Firefox shows the Firefox hint; the Web-bit V2 shows
    the Bluetooth dialog disabled with "has no Bluetooth".
53. Is the board's console output (`print`) visible over Bluetooth while the USB REPL is also attached (`os.dupterm` slot 1; slot 0 on the ESP32-S2, which has no slot 1)? Report
    if the USB REPL loses output.

## Phase 5: ESP-NOW radio stick and Radio blocks (docs/espnow-upload.md, docs/radio.md)

54. Radio dialog: create an access code, enable radio upload on a target (iot:bit), set up a second board as the stick (Web-bit V2
    also works as a target). The stick's USB serial shows no REPL output; holding B while resetting gives the REPL back.
55. Unplug the target from USB (power bank). **Download** -> *Radio (ESP-NOW)* lists it with a plausible signal; upload runtime +
    program works, the board restarts, the program runs. Time it (program only and with runtime).
56. A board with another access code is counted as foreign and not listed; a wrong code on the editor fails with a clear message.
57. Change the access channel (`rfchan` in `/espnow.json`) of the target; the scan still finds it.
58. Distance: upload at 1 m, 5 m, through a wall; lost frames are repaired, no `.part` file stays after a pulled plug.
59. Two boards in range, upload to one, the other stays untouched. A second editor while the first uploads shows *busy*.
60. Memory: `gc.mem_free()` idle with espnow on, during an upload, with WiFi + MQTT running too (decision gate D6, `MAX_WORKERS` 6 on `MemoryError`).
61. WiFi + ESP-NOW on one board: an MQTT program stays connected while it is uploaded to over radio (channel conflict?).
62. Pure Python AES speed: time a 20 KB runtime file; does the firmware have `cryptolib`?
63. `sta.config(channel=)` and the service thread calling `espnow` do not crash; the USB REPL still works with ESP-NOW and BLE on.
64. Radio blocks: two boards in one group exchange number / string / value; a third board in another group receives nothing; signal strength is plausible.
65. Radio blocks and the radio upload at the same time on one board work (shared core).
66a. Soft reboot loop: with radio upload enabled, 10 times Ctrl-C, Ctrl-D, wait 8 s: the REPL must come back every time (iot:bit: 12 of 12 with
    the 0.7.2 runtime; before the fix it froze at the 2nd to 5th reboot). Web-bit V2 (2026-12-28, flash erased and MicroPython 1.29.0 written
    again): 20 of 20 USB sessions (Ctrl-C, raw REPL write of `program.py`, Ctrl-D) each followed by a radio check (19 or 20 of 20 PINGs
    answered), no hang.
66b. Editor driven uploads, stick iot:bit, target Web-bit V2 (10 per series, duration 6.3 to 14.9 s per successful upload):
    0.7.2 runtime: 4, 4, 7 of 10 (also 6, 3, 0, 0 of 10 in later A/B runs); with the receive fixes: 9, 9, 10 of 10;
    after repeated messages stopped counting as bad: 10 and 10 of 10. The final build: 2, 8, 8 of 10, then (after the role swap below) 2 of 10; swapped roles 8 and 9 of 10. The failures are lost control messages (list in
    `docs/espnow-upload.md`).
66g. Build 0.7.4 (2026-12-28, real editor in Chromium on the Pi, stick iot:bit, target Web-bit V2, 10 uploads per series): channel fix alone
    7 of 10 (failures: checking a file, stopping the program, checking a file); with repeated requests 10 and 10 of 10; final build
    (all three steps) 20 of 20 in a row (7.9 to 11.1 s per upload), roles swapped (Web-bit V2 stick, iot:bit target) 8 of 10 (failures:
    "Timeout while restarting the board", "Timeout while greeting the board", the last two runs). Wrong access code 2 of 2 rejected
    (4 of 4 over the whole day) and `program.py` unchanged (hash and size compared before and after). Stick lost (USB device disabled
    for 3 s, N=3 uploads per series so the next upload runs in the same page): five series; in four the cut came at the end and run 2
    ended "uploaded ..., but the console could not reconnect: The radio stick was unplugged or stopped answering", in one (cut 3 s after
    the start) "The connection to the board was lost"; in all five the next upload in the same page worked at once. USB: one raw REPL
    write of `program.py` per board (not through the editor's USB dialog), verified by reading it back, followed by a radio upload.
66h. Roles swapped (Web-bit V2 = stick, iot:bit = target), cause of the failures of 66g (2026-12-28, taps of the stick's USB frames, a log of
    FINISH on the target, stick heap log): two series of the 0.7.4 build, 22 uploads (16 OK, then run 17 failed "Timeout while restarting
    the board" and runs 18 to 22 "Timeout while greeting the board") and 25 uploads (run 1 failed, runs 2 to 25 failed the same way). In
    both, the program was complete on the board and the target had executed FINISH (log: one entry); only its reply was lost, and the
    board resets 300 ms after answering, so it cannot answer the repeats. The failed upload left its dead session as the page's active
    connection, so every later upload failed at HELLO. The stick's heap is not involved (2 MB free before and after garbage collection).
    0.7.5: 25 of 25 uploads in a row in the same roles (6.7 to 13.8 s); usual roles 12 of 12 (iot:bit stick, Web-bit V2 target). The
    new confirmation of a lost FINISH reply was forced on the real boards (the target does not answer the first FINISH of an upload,
    debug copy of `_bleproto.py`): 4 of 4 uploads OK, 18 to 25 s each; an earlier try with a debug bug that never answered any FINISH:
    4 of 4 failed with "The board did not confirm the restart", the link dropped each time.
66i. Stick lost in the middle of the DATA phase (45 KB program so the transfer takes about 10 s; USB device disabled for 3 s, 4 s after the
    upload began; usual roles): three tries (4.9 to 7.8 s: "The connection to the board was lost" / "The radio stick did not answer"),
    each time the old program was intact and the next upload in a new page worked; no `program.py.part` 40 s after the cut (the board
    deletes it when the 30 s idle timeout closes the session). A first try, where the board was reset by a bench tool before that
    timeout, left a stale `program.py.part` on the flash (it is overwritten by the next transfer of the same file and ignored otherwise).
    Cuts that came later (three tries at 3 to 5 s with a 9 KB program) landed after the file was complete: the new program was whole.
66j. USB through the editor's own Download path (Chromium, no radio set up in that profile): Web-bit V2 1 of 1 (file replaced, read back), iot:bit
    2 of 2 (second program read back); a second USB upload in the same page to the Web-bit V2 failed with "The device has been lost"
    (the native USB port re-enumerates after the board's restart; a new page works).
66k. Web-bit V2 USB uploads through the editor, one page, remembered port (0.7.6; the browser's chooser only answers the first request, later
    `getPorts()` lists the allowed port again): 10 of 10 uploads in a row, plus 5 of 5 in a second page; the browser reported a USB
    disconnect / connect pair about 12 ms apart after the restarts and the editor reopened the port each time, one `requestPort` call
    per page. iot:bit (USB serial chip, no re-enumeration): 5 of 5, last program read back. Radio uploads in the usual roles afterwards:
    5 of 5 (8.8 to 10.7 s). With 0.7.5 the second upload in a page failed with "The device has been lost".
66l. 0.7.6 round 5 build (same-id safety, cancellable wait): Web-bit V2 10 of 10 USB uploads in one page (one `requestPort` call); the radio
    stick setup started 2 s after a USB upload and its restart worked (the radio-stick message appeared, the port was not held
    afterwards; the Web-bit V2 was set up as target again and 3 of 3 radio uploads followed); iot:bit 3 of 3 USB uploads; radio uploads in the
    usual roles 3 of 3. Only one Web-bit V2 was available, so the two-boards cases are unit tests.
66c. Wrong access code (browser profile with another code): "No board answered. Is it powered, in range and enabled for radio upload with
    this browser's access code?" after 2.1 s, `program.py` on the board unchanged (2 of 2 attempts; an earlier attempt showed "not a radio
    stick" because the stick was left at its REPL by a bench tool).
66d. Stick lost during an upload (the stick's USB device was disabled for 3 s with `authorized` in sysfs, 4 s after the upload began), three tries:
    twice the upload finished anyway (17.8 s, "uploaded ... but the console could not reconnect"), once it failed ("Timeout while checking a
    file", 9 s). The next upload in the same page failed at once with "Could not connect to the board" (stale port, message not
    specific); a new page worked again, sometimes only after one failed run. Resetting the stick with RTS while Chrome holds the port does
    nothing, so that is no test.
66e. Role swap (Web-bit V2 = stick, iot:bit = target): 10 of 10 with a 80 ms scan dwell; with the final build (40 ms, repeated with 100 ms
    when nothing is heard) 8 of 10 and 9 of 10. Swapped back afterwards: Web-bit V2 target, iot:bit stick.
66f. CPython host through the real stick (`PING` x 300): 5, 5, 6 lost (receive fixes) against 14 to 34 before; sessions (scan, open, handshake, 5 PINGs, BYE) in a
    loop: 25 of 25 opened.
66. Stick serial: Chrome on Windows and Linux find the stick again after replugging; with two USB serial devices the port chooser appears.

## Phase 6: Fox:bit (docs/pins-foxbit.md) - nothing has run on real hardware

Keyestudio Fox:bit FB0001. Every value tested here is a constant in `runtime/espbits/boards/foxbit.py` (and `sim/profiles.ts` for the
simulator); a result that differs changes the constant, not the logic. Items are numbered F1 .. F20 so they do not collide with the numbered list above.

* F1. (chip and flash done 2026-12-29: ESP32-D0WD-V3 revision v3.1, 4 MB, no PSRAM; the automatic reset works) `esptool flash_id`: chip (the manual says ESP32-D0WDQ6, the module is a WROOM-32E "MGN4", so expect an ESP32-D0WD-V3 family chip), flash size (expect 4 MB), PSRAM (expect none). In the flasher dialog the log says "ESP32" and
  installs `ESP32_GENERIC`. Does the automatic reset through the CH340 work? If not: hold button A, press RESET, then flash. The backup `.bin` is 4 MB.
* F2. Install the runtime; "Hello" scrolls over the 7x5 matrix. `os.statvfs('/')` free flash is noted.
* F3. I2C scan on SDA 21 / SCL 22: expect 0x38 and 0x6B (the photo shows the 0X6B link fitted, 0X6A empty). Report every other address.
* F4. Pixel order: `plot x 0 y 0`, `plot x 6 y 0`, `plot x 0 y 1` and `plot x 6 y 4` one at a time (brightness 40). Pixel 0 must be top left, 6 top right,
  0 / 1 below 0 and 34 bottom right with the edge connector pointing down; red / green order must be correct. If not, edit `MATRIX_ORDER` /
  `MATRIX_FLIP_X` / `MATRIX_FLIP_Y` in `foxbit.py` (the vendor Arduino order is `"cols-snake"`) and repeat.
* F5. `show string "HELLO"`, `show number 42`: readable, one character is centred in the 7 columns.
* F6. Brightness and current (USB meter): `show color white` at brightness 40, 100 and 255. The sum limit `LED_MAX_SUM` (6000) must keep the supply
  below 500 mA and the board must not reset. Write down mA per brightness; correct the constant.
* F7. Light sensor covered / lit (polarity of `light level`), microphone quiet / loud (`sound level`, DC bias), buzzer tone and melody.
* F8. Accelerometer: `acceleration` with the board flat, front up (z must be +1000), standing with the edge connector down (y must be +1000, gesture "logo up"),
  tilted right (right edge down, x must be +1000, "tilt right"); shake and tilt gestures. "Logo up" = edge connector down, "logo down" = edge connector up.
  `IMU_SIGN = (-1, -1, -1)` is derived from the silkscreen axis cross and the MicroBlocks firmware; wrong signs: edit `IMU_SIGN` in `foxbit.py`.
* F9. Touch: logo pad and the pads on P0, P1, P2, P6, P12: idle and touched readings (`machine.TouchPad`), the relative 30 % rule triggers on a finger.
* F10. Buttons A / B: active low, `A+B`. Safe mode: hold B while resetting (the program does not start). Holding A at reset enters the bootloader.
* F11. Edge outputs P7 .. P10: digital, PWM, servo. P13 .. P16 with and without an SD card inserted. P3 is refused as an output with the reservation message; P4, P5 and P11 are refused as outputs too but can be read as inputs.
* F12. P0 / P6 / P12 as outputs; then press RESET while an add-on holds P0 high: does the board still boot (flash voltage)? Test a NeoPixel strip on P12.
* F13. ADC2: `analog read pin P1` works without WiFi; after `connect to WiFi` the block stops with the "ADC2" message, and stays so after `disconnect`; P2 keeps working with WiFi. Same with ESP-NOW / Radio blocks and no WiFi connection (the station interface is on); real ADC2 behaviour is what the rule assumes, report any difference.
* F14. `oled show text` stops with "no OLED on the Fox:bit".
* F15. Super:bit on I2C (0x40): motor, servo, stepper.
* F16. Super:bit ultrasonic on ports P1 P2 and the RGB strip on P12 (NeoPixel block), buzzer on P0.
* F17. Super:bit supply through the edge connector: direction and level of P0 at reset (check with a meter before connecting).
* F18. Bluetooth upload (items 41 .. 53 above) and WiFi / MQTT upload (items 67 .. 77 below) and radio stick upload (items 54 .. 66 above, the Fox:bit is board code 4 and shows as "Fox:bit" in the stick list) on the Fox:bit, as target and as stick. `gc.mem_free()` with nothing, Bluetooth on, ESP-NOW on and 8 workers (no PSRAM); ADC2 pins stop working while ESP-NOW is on (F13).
* F19. 30 minute soak with two `forever` loops and a text animation on the matrix: no reset, no heat problem.
* F20. Photos of the board front and back were compared with `docs/pins-foxbit.md` on 2026-12-27 (done); repeat only for another board revision.

## Phase 7: WiFi upload over an MQTT broker (docs/mqtt-upload.md, docs/broker-setup.md)

67. Setup over USB on iot:bit, Matrix-bit, Web-bit V2 and Fox:bit: the board joins the WiFi (2.4 GHz) and its presence appears on the broker
    (`mosquitto_sub -t 'espblocks/#' -v`); it turns `offline` about 45 s after you pull the power (LWT latency) and `online` again after boot.
68. Upload over the public HiveMQ broker (preselected) from Chrome on Windows and on Android: runtime + program, restart, console
    returns (`WiFi: <name> (running)`). Time the first (with runtime) and the second (program only) upload.
69. Upload over your own Mosquitto (wss with Let's Encrypt, FritzBox port shares 8884 / 80, MyFRITZ! name); also from outside the LAN
    (mobile data). If you have DS-Lite: the IPv6 case works, the IPv4 share does not.
70. Wrong access code: the board is not listed (counted as another code); second editor tab: "in use by another editor".
71. Pull the power or the WiFi in the middle of an upload, then upload again: no `.part` file, the old program still runs until FINISH.
72. Router reboot and broker restart: the board reconnects by itself (back-off 5 s to 60 s) and the presence returns.
73. A program with `wifi.connect` + `mqtt` blocks runs while the board is uploaded to over MQTT (different client ids, no disconnect);
    `wifi.disconnect()` in the program: the upload network is joined again within about 5 s.
74. Safe mode (hold B while resetting): the program does not start but the WiFi upload still works.
75. Memory: `gc.mem_free()` with WiFi upload only / BLE only / both / with ESP-NOW / with 8 workers / during a full-runtime upload.
    On `MemoryError` lower `_sched.MAX_WORKERS` to 6 while `/mqtt.json` is enabled and write the numbers into D6.
76. Is the pure Python AES fast enough over WiFi (time of the 22 KB runtime upload) and is `cryptolib` present in the firmware?
77. `/mqtt.json` cannot be read or written through the upload protocol; *Disable (USB)* removes it and with it the WiFi password.

### Android over WebUSB (task 210, never tried on real hardware)

78. Fox:bit (CH340) on the Android tablet (Chrome, OTG adapter, data cable): *Flash firmware* -> Chrome's device list shows the board, Android
    asks for permission once, *Connect and flash* works at 230400 (note whether the board needs the BOOT / A button for the reset into the
    bootloader). Then try 460800 and 921600 (any "Failed" / hash mismatch means lost bytes: report the speed).
79. Same board: *Install runtime now*, then *Download* a program: the console shows the output, *Reset* restarts the board, *Stop* interrupts
    it. Pull the cable while the console is open: the console must say the link is lost, replug and *Download* again works.
80. Second *Download* after the permission was granted: no device list appears (remembered device), the upload starts directly.
81. Cancel the device list once: no second list opens, the message names data cable / OTG. No cable: same message.
82. iot:bit (CH9102, CDC-ACM) and the Web-bit V2 (native USB, hold BOOT while plugging in for flashing) on the tablet: flash + download.
83. Radio stick and Bluetooth / WiFi setup over USB from the tablet; afterwards the wireless Download from the tablet.
84. Tablet in portrait (800 px wide): header buttons do not cover the Blocks / JavaScript toggle, dialogs reachable with touch.
85. Tablet with Chrome in "Desktop site" mode (default on large tablets): the flasher dialog says "USB method: WebUSB". If it says Web Serial
    and the list is empty, use "Try the other USB method" and report the user agent (`navigator.userAgent`) and the screenshot.

## Round 0.8.2 findings (2026-12-29)

* Touch baseline on the Web-bit V2: after a deep sleep (power-up like start) the first touch reading was [21191, 19146, 11401,
  19819, 19160, 18834] instead of about 11000, 30 ms later normal (reproduced 3 of 3 after `machine.deepsleep`, never after
  `machine.reset()`). The runtime now takes the idle level from readings that agree within 10 % (at most 12 rounds of 25 ms) and
  lets it follow readings back towards "idle" (a finger resting at start).
* ADC2 with the radio: `ADC(12/13).read_u16()` on the Web-bit V2 returned plausible values with the station interface off, with
  it active, and with ESP-NOW active and sending broadcasts; no error, noisier while sending (8 readings of GPIO12 during
  sending ranged 904 to 2720).
* Hardware proof (measured with the build numbered 0.7.7, released as 0.8.2): touch baseline right in 24 of 24 starts (14 after `machine.deepsleep`, 10 after `machine.reset`; idle 10900
  to 12100, none outside); in a control run 4 of 4 first rounds after deepsleep were wrong (about 19000 to 21000) and the settled
  baseline right. OLED of the iot:bit with the real runtime: frame with corner marks and text complete on all four edges, a cleared
  display dark (no lit column, no dot; the camera resolves edges and corner marks, not single pixels); the dot at the top left of
  the earlier picture was most likely leftover RAM content (the radio stick never draws), it is gone after the init clear. USB
  uploads (Web-bit V2, one page) 3 of 3; radio uploads 3 of 3 (a first try of 3 failed only because a bench tool had left the stick
  at its REPL).
* Round 7 follow-up (0.8.2): the baseline now follows ONE rule: readings on the idle side (below it on the S2, above it on the
  ESP32) that stay within 10 % of each other for 10 polls (200 ms) become the baseline, with no factor limit (a baseline in the
  millions recovers); a single odd sample, alternating readings and a long touch never change it. Hardware: baseline right in 10 of
  10 starts (5 after deepsleep, 5 after reset), still right 600 ms later (it only follows noise by a few counts); OLED detection
  20 of 20; USB uploads 3 of 3; radio uploads 3 of 3 (8.0 to 12.9 s). The first 300 ms of the touch set-up (bounded settle loop) run
  inside the first touch call of a program, under the init lock.
