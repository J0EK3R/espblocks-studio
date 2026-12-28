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
| "busy" | another radio stick talks to it; wait 30 s (the same stick takes its own session over at once) |
| "not a radio stick" right after plugging in | the stick restarts when the port is opened and needs 3.0 to 3.7 s; the editor asks three times (0, 2, 4 s) before it gives up |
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

## Radio measurements (2026-12-28, iot:bit stick + Web-bit V2 target, both MicroPython v1.29.0, 2.4 GHz at the bench)

What was measured and what the code does about it:

* **ESP32-S2 receive padding.** `esp.recv(0)` on the Web-bit V2 returned about 5 to 8 % of the packets as a 1468 byte buffer (the packet
  followed by zeros); the message tag did not verify and the request was dropped (CPython host driving the real stick, 300 PING
  requests per run: 14 to 34 lost). `Core.poll` cuts the zero padding off packets longer than 250 bytes and the service round waits 5 ms
  for its first packet (`RX_WAIT_MS`); the same runs then lost 5 to 9 of 300. A longer wait on the stick side (2 ms in `Bridge.pump`)
  made it much worse (up to 285 of 300 lost) and was removed.
* **Repeated messages are not "bad".** The stick sends a message again when the board's radio ACK is lost, so a healthy session produces
  repeats. They were counted as bad messages; 20 of them within one minute (`BAD_LIMIT`) made the board ignore everything until the
  minute was over (editor: several uploads in a row failed with "Timeout while greeting the board"). Authentic repeats now only count
  against a separate, much higher limit (`DUP_LIMIT`, 600 per minute).
* **BUSY after a lost BYE.** A BYE that did not arrive locked the same stick out for 30 s (in a loop of 25 sessions, sessions 14 to 22 got
  BUSY). A new handshake from the sender of the established session now replaces that session at once (25 of 25 sessions open
  afterwards); another stick still gets BUSY.
* **Stick start time.** The stick answers HELLO 3.0 to 3.7 s after the port was opened (the USB serial chip resets it); the editor gave up
  after one try of 3 s ("not a radio stick"). HELLO is now tried three times, 2 s each.
* **Slow beacon answers.** A scan listens 40 ms per channel; the iot:bit computed the beacon tag (a pure Python HMAC) for every probe and
  answered late, so a Web-bit V2 stick found it in 0 of 10 scans. The beacon is now computed once per body; still only 2 of 12 scans
  heard it with a 40 ms dwell (12 of 12 with 80 ms), so a scan that heard nothing is repeated once with a 100 ms dwell.
* **`JITTER_MS` must stay 100.** With 20 or 30 ms the Web-bit V2 target failed almost every editor-driven upload (1 of 20 and 0 of 36 OK, its
  replies unacknowledged in the one trace taken, mostly "Timeout while greeting"); with 100 ms and otherwise identical code 9 of 10. Cause not found.
  A scan dwell of 80 ms (instead of 40) did the same to that direction (9 of 20 OK instead of about 90 %).

Editor driven uploads (`program.py` of one letter, about 10 s each), stick = iot:bit, target = Web-bit V2: see `docs/hardware-test.md`
items 66b to 66f for the run lists. They are not reliable yet: series ranged from 0 of 10 to 10 of 10. The failures are single
control messages that are lost on the air (the editor waits 8 s and does not repeat them): "Timeout while checking / reading / starting /
finishing a file", "stopping the program", "greeting".

## Which channel the editor opens (0.7.4)

A board answers a probe after a random delay, so the stick has usually hopped on when the beacon arrives; the channel the stick
reports is not the board's channel. The editor took it anyway (a board on channel 1 was opened on 2 to 5) and then lost about 17
of 25 requests (CPython host through the real stick, 29 sessions: 25 with at least one lost request against 13 of 30 when the
board's own channel was opened). It now opens the channel from the authenticated beacon body (the most frequent valid value of all
beacons of that board); the stick's hop channel is only the fallback. Excluded as causes: `set_channel` failures (every call
returned True and read back right), a wrong `config("channel")` on the target, heap, channels 12 / 13, a pause after the scan.

## Repeated requests (0.7.4)

The editor sends an unanswered request again (identical message, 1.2 s, 3 times); the board answers a repeat from a small cache
without running the request twice. Details and the compatibility rules: `docs/secure-channel.md`.

## A lost stick and Ctrl-C (0.7.4)

When the radio stick disappears (unplugged, port taken by another program) a running link ends at once with "The radio stick was
unplugged or stopped answering"; the next upload in the same page opens the stick again, or says "The radio stick is not connected
or is used by another program" instead of a misleading "Could not connect to the board". On the board the runner thread now clears
`running` whenever its loop ends, and a Ctrl-C while `stop_runner()` waits for the thread no longer leaves a half-stopped runner.

## A lost reply to FINISH (0.7.5)

Measured with the roles swapped (Web-bit V2 stick, iot:bit target; three failures in three series, taps of the stick's USB frames
and a log on the target): the program was complete on the board, the target did receive FINISH and reset, but its reply was lost.
The board resets 300 ms after answering, so it cannot answer the repeats (the first comes after 1.2 s); the editor reported "Timeout
while restarting the board" and kept the dead session as the active connection, so every later upload in the same page failed with
"Timeout while greeting the board" until the page was reloaded (series of 25 and 22 uploads: one failure, then all the rest).

Now: a failed `finish()` drops the connection (the next upload opens a new one), and on a radio link a timeout of FINISH is
confirmed instead of reported: the editor opens a new session, compares size and SHA-256 of every file of the upload with STAT and
sends FINISH again. Success is only reported when the files are proven to be on the board and the second FINISH was answered; a
board that already restarted restarts once more (about 5 s, only in this rare case). Otherwise the upload fails with "The board did
not confirm the restart (...)". The board side is unchanged: no protocol change, an old board works the same.
