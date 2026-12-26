# Hardware test checklist (iot:bit)

Nothing of the runtime has run on real hardware yet. Please go through this list with one board and report
failures (with the serial console output). Use Chrome or Edge (Web Serial).

1. Flash a generic ESP32 MicroPython firmware (v1.24 or newer) once, e.g. with esptool or the esp web flasher.
2. Open the editor, create a project, click Download, pick the port (CH9102, vendor 0x1A86). The console panel
   must show `Program uploaded.`; a second download must skip the runtime upload (hash unchanged).
3. OLED: text appears. If the picture is shifted by two columns or garbled the chip is an SH1106: report it.
4. Buttons: A, B and A+B events; hold B while resetting: safe mode (no program started).
5. RGB LEDs: `show color`, brightness, rainbow, clear.
6. Buzzer: `play tone`, melodies, `rest`; check the pitch and that it stops with `stop all sounds`.
7. Touch pads P, Y, T, H, O, N: do the events fire on touch and not by themselves (thresholds = idle * 0.7)? Is
   the mapping to the printed pad names right?
8. Light and sound level: does a covered sensor give a low value? Is the polarity right?
9. IMU: acceleration signs, rotation, gestures (shake, tilt left/right, logo up/down). Report wrong axis signs.
10. I2C scan: expect 0x3C, 0x6B, 0x30 and the unknown 0x7E (ignored).
11. Soak: a program with three `forever` loops and button handlers running 30 minutes without a crash or reset.
12. Reconnect: unplug and plug the board, Download again; stop with Ctrl-C in the console.

Later phases: Super:bit (servo/motor), NeoPixel strips, WLAN/MQTT, Matrix-bit and Web-bit V2.
