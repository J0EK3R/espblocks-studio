# Wireless upload over ESP-NOW (radio stick)

Upload without a cable per board: one ESP32 board stays on the PC as the **radio stick**, the editor uploads through it to any
board in range that has radio upload enabled. Encrypted end to end (`docs/secure-channel.md`), the stick only relays.
Needs Chrome or Edge (Web Serial) or Chrome on Android (WebUSB, see getting-started.md). Targets: iot:bit, Matrix-bit, Web-bit V2, Fox:bit.

## Set up (once)

1. Press the **Radio** button in the editor header. Create an access code (**New access code**) or enter your own passphrase. Write
   down the pairing string (**Show pairing string**) to use the same code in another browser (**Import pairing string**).
2. Connect a target board over USB, give it a name and press **Enable radio upload on this board (USB)**. It stores the key in
   `/espnow.json`.
3. Connect the board that becomes the stick over USB and press **Set up this board as radio stick (USB)**. Leave it plugged in.
   To use it as a normal board again: **Disable stick (USB)**, or hold button B while resetting.

## Upload

Press **Download**, choose *Radio (ESP-NOW)*, pick the board from the list (name, type, channel, signal strength). Boards with
another access code are counted but not listed. A board that changed its WiFi channel is found again by the scan. Only one
host can talk to a board at a time (*BUSY*); a stuck session ends after 30 s.

## Limits

* The board starts the radio when it starts the program; ESP-NOW and WiFi / MQTT share it (the radio is started lazily and
  only when about 30 KB of heap are free).
* Speed is lower than USB; lost messages are repaired (resume by offset).
* The stick is a USB serial device: Web Serial cannot identify ports, so the editor remembers its vendor/product id and asks
  the browser's port chooser when more than one fits.

## Problems

| Symptom | Reason |
|---|---|
| "No radio stick found" | stick not plugged in / `/bridge.json` missing / browser has no Web Serial / WebUSB |
| board not listed | wrong access code (shown as foreign), out of range, radio upload not enabled, safe mode does not stop it but a crashed program may |
| "busy" | another editor talks to it; wait 30 s |
| USB session (Download over cable, install, enable) freezes the board after the restart | fixed in 0.7.2, see below |

## USB sessions and the radio service thread

A board with radio upload enabled runs one background service thread (`_xport.Runner`). Measured on the iot:bit
(ESP32, MicroPython v1.29.0, ESP-NOW enabled, 2026-12-28): a soft reboot with Ctrl-D while that thread was alive froze
the board - no `MPY: soft reboot` text, no REPL, no reaction to Ctrl-C - in 4 of 4 series at the 2nd to 3rd reboot
(also with the console tee removed, and with the receive interrupt off at the 5th; only a reset through RTS recovered the board). Not frozen: 10 of 10 reboots with `machine.reset()`, 8 of 8 soft reboots with
radio upload disabled, 15 of 15 and 6 of 6 soft reboots after the service thread had been stopped first, and 12 of 12 with
the fix of 0.7.2 (below). A soft reboot with ESP-NOW active but the thread stopped, and with the radio switched off but
the thread alive, was also fine (6 of 6 each). So the live thread together with the active radio is the trigger; the exact
place inside the firmware is not known.

The editor restarts a board with Ctrl-D after every USB session (Download over cable, install runtime, enable or disable
radio upload, stick setup), so the board now makes sure the thread is gone before the REPL is reachable:

* `boot.run()` does not return to the REPL while a wireless transport runs. After the program ended (or in safe mode) the
  main thread waits (`_xport.park`), so the board still answers a wireless STOP and upload.
* Ctrl-C (the first byte of every USB session) ends the wait; the service thread is stopped (`Runner.stop` waits up to
  1 s for it to leave its loop) and then the REPL appears. The radio is off at the REPL until the next restart.
* `machine.reset()` after an upload (FINISH) is unchanged.
