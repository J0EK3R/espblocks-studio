# Wireless upload over WiFi and an MQTT broker (task 204 part B)

Upload to a board that is on your WiFi, from any browser that can reach the same MQTT broker: no cable, no radio stick, also
from another room or (with a broker on the Internet) another place. The program travels **end to end encrypted** with your
access code (`docs/secure-channel.md`); the broker only relays ciphertext.

```
browser --wss--> MQTT broker <--plain TCP (LAN or Internet)-- board
```

Works on iot:bit, Matrix-bit and Web-bit V2. Chrome, Edge or Firefox (no Web Serial or Bluetooth needed for the upload itself).

## Set up (once per board)

1. Get a broker: a public test broker (HiveMQ, Mosquitto test) is preselected in the dialog, or run your own
   (`docs/broker-setup.md`, recommended for anything but trying it out).
2. Press **WiFi** in the editor header. Check the broker addresses (the browser needs `wss://...`, the board needs a host and a
   plain TCP port; they can differ, e.g. the board uses the LAN address of your own broker). Optional broker user / password.
   The *channel* is a random namespace on the broker (not a secret).
3. Create the access code in the **Radio** dialog if you have none (the same code pairs ESP-NOW and WiFi), then connect the
   board over USB, enter the WiFi name and password and press **Enable WiFi upload on this board (USB)**. The board stores the
   WiFi password and the master key (never the access code) in `/mqtt.json`. The password can only be written and removed over USB.
4. The board joins the WiFi and shows up on the broker. Press **Download**, choose *WiFi (MQTT broker)*. With one board online it
   is taken at once, with several you pick one.

## What happens

* The board keeps a retained, authenticated presence message `espblocks/<channel>/<board id>/hello` on the broker with a last
  will: it turns `offline` about 45 seconds after the board lost power or WiFi. The editor lists only online boards that belong
  to your access code (others are counted).
* The editor and the board exchange handshake and data envelopes on `.../req` (editor to board) and `.../res` (board to editor).
  One session at a time (a second editor gets "in use by another editor").
* After the upload the board restarts, joins WiFi and the broker again (up to 45 s) and the console comes back.

## Shared WiFi with your program

The upload service owns a *default* network (`wifi.set_default`). A program that calls `wifi.connect(other network)` wins while
it runs; `wifi.disconnect()` ends only the program's connection, the board then joins the upload network again. The `mqtt`
blocks keep their own client (client id differs from `espblocks-<board id>`), so program and upload service do not disturb each
other. WiFi costs memory (see D6 in `docs/decisions.md`); if the free heap is below 30 KB the service waits instead of failing.

## Security

* Confidential and tamper proof: AES-256-CTR + HMAC with fresh keys per session, replay protection. A broker operator cannot read,
  change, inject or replay an upload.
* Visible to the broker operator: that boards exist, their names, types and runtime version (the presence is authenticated, not
  encrypted), message sizes and timing, the topic names.
* The board talks plain TCP to the broker (no TLS, it would cost about 40 KB of RAM). On an untrusted network anybody can see the
  metadata above; with an own broker on the LAN there is nothing to see.
* Anybody who can publish to the broker can try to guess the access code offline from recorded messages: use a generated code.
  A broker user / password and an ACL limited to `espblocks/#` keep strangers out (`docs/broker-setup.md`).
* A flood of bad messages makes a board ignore everything for a minute (denial of service only).

## Problems

| Symptom | Reason |
|---|---|
| "Could not reach the broker ..." | wrong address, the certificate of the wss port is not trusted, the port is not shared, a firewall |
| "This page is served over https: ... only wss://" | `ws://` is only for localhost; use `wss://` |
| "No board answered" | board off, no WiFi / wrong WiFi password, wrong broker or channel on the board, another access code |
| "... offline" | the retained presence says offline: the board lost power or WiFi |
| "in use by another editor" | a session is open somewhere; it ends 30 s after the last message |
| board never appears | the board could not join the WiFi (2.4 GHz only) or low memory (see the board console over USB) |
