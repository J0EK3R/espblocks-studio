# Secure channel (task 204)

Used by every transport that is not a point-to-point cable: ESP-NOW today, WiFi / MQTT next. Implementation:
`runtime/espbits/_seccha.py` + `_aes.py` (board), `editor/secure/*` (editor). Golden vectors: `test/vectors/secure-vectors.json`
(generated with node crypto by `scripts/gen-secure-vectors.js`, checked by both implementations).

## Keys

* The user has one **access code** (16 random base32 characters by default, or an own passphrase of 8+ characters) and a random
  16 byte **salt**. They live in the editor's localStorage (`espblocks.profile`) and travel between browsers as a pairing string
  `espb1:<salt>:<code>`.
* `master = PBKDF2-HMAC-SHA256(code, salt, 100000, 32)`, computed in the editor with WebCrypto. The board only ever gets `master`
  (in `/espnow.json`, written over USB), so it never runs the slow derivation.
* Handshake key `k_hs = HMAC(master, "espblocks-hs-v1")`.

## Handshake (two nonces, fresh keys per session)

1. Editor -> board `HS1`: `cn` (16 random bytes), tag with `k_hs`.
2. Board -> editor `HS2`: `bn` (16 random bytes), tag with `k_hs` over `bid | cn | bn` (`bid` = 6 byte board id = its MAC).
   A busy board answers `BUSY`.
3. Both derive `prk = HMAC(master, "espblocks-session-v1" | bid | cn | bn)` and four directional keys
   (`eh\x01`, `mh\x01`, `eb\x01`, `mb\x01`: encryption and MAC key for each direction).

## Envelope

`ver | type | seq u32 BE | ciphertext | tag16`. AES-256-CTR (nonce12 = `seq` BE + 8 zero bytes, then a u32 BE block counter),
tag = first 16 bytes of HMAC-SHA256 over everything before it (encrypt-then-MAC). Each direction has its own key and a
strictly increasing `seq`; a repeated or older `seq` is dropped (replay protection). A message that fails the tag is dropped
silently; 20 bad messages per minute make the board stop answering for the rest of that minute (flood guard).

## Sessions

One session at a time. While one is alive other hosts get `BUSY`; a session that was silent for 30 s can be taken over.
The board beacon carries `HMAC(k_hs, "beacon" | bid | body)[:16]`, so the editor can tell boards of its own code from foreign ones.

## What it protects, and what it does not

* Confidentiality, integrity and authenticity of every upload frame and of the console, replay protection inside a session.
* The access code is the only secret: anybody who can guess it can talk to the board. Offline guessing from captured
  messages is possible; the 100000 PBKDF2 rounds slow it down, a generated code makes it infeasible.
* Not hidden: that a board exists, its type, name and runtime version (the beacon is authenticated, not encrypted).
* AES-CTR on the board uses `cryptolib` when the firmware has it, otherwise the pure Python `_aes.py` (slow, unmeasured on hardware).

## Known weaknesses (denial of service only)

* A replayed old `HS1` can replace a pending handshake slot; it cannot reveal or forge keys, it only makes the legitimate host retry.
* The flood guard (20 bad messages per minute) also silences a legitimate host for the rest of that minute while someone floods
  the board. Accepted: an attacker in radio range can jam ESP-NOW anyway.
