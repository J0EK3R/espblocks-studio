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
