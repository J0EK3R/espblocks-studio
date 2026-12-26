# Radio blocks (ESP-NOW broadcast)

`radio` blocks send small messages between boards, like the micro:bit radio. They use ESP-NOW broadcast, no router, no
pairing. **Not secure:** anybody in range can send to or listen to a group. Use the secure upload for programs.

Blocks: set group (0-255), set channel (1-13), set transmit power, set transmit serial number, send number / string / name =
value, on received number / string / name = value, received packet (signal strength, serial number, time).

Packet (inside one broadcast): `0xE6 | type | group | serial u32 LE | time u32 LE | body`; boards ignore other groups in
software. Strings are cut to the packet size. The radio starts with the first radio block (not at boot), and is shared with
the upload transport and WiFi / MQTT.

Simulator: two simulator windows of the same browser exchange packets; the **Radio** panel shows the group and the last
packets and injects a received packet so a single board can be tested.

Python: `from espbits import radio`; the PXT export uses the same names (`radio.send_number(1)`).
