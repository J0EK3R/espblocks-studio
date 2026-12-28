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

## Repeated requests (0.7.4)

A radio loses messages (about 2 to 3 % of the requests of an upload on the bench), and the editor used to answer a lost request or a
lost reply with an 8 s timeout. On a lossy transport (`repeatMs`, ESP-NOW: 1200 ms) the editor now sends a request that got no reply
again, up to 3 times, within the same total timeout as before.

* The repeat is the **identical sealed message** (same sequence number, same bytes). Nothing is sealed twice under a used sequence
  number, so no nonce is ever reused.
* The board keeps the sealed answers of its last 4 requests (at most 1200 bytes; per session, gone with it). A message that
  passed the tag check but has an old sequence number is a repeat: the board sends the recorded answers again, byte for byte, at most
  4 times per request, and runs nothing. A repeat that arrives while its request is still being processed (or any message that
  arrives meanwhile) is ignored. A request the board never saw has no sequence number older than the newest, so the repeat is
  simply run. A request that dropped out of the cache is not answered again (the editor's total timeout ends it as before).
* Replay protection is unchanged: a frame from an old session does not verify under the new keys; a replayed frame of this session can
  only make the board send an answer it already sent.
* The editor accepts each sequence number of the board once within a window of 16 (an answer that was resent can arrive after a newer
  console frame); older or seen numbers are dropped.
* FINISH keeps its behaviour: the board resets, no answer is needed, a successful reconnect means success.
* Compatibility: an old editor never repeats (the board still resends a cached answer when the radio stick repeats a message, the old
  editor drops it as seen); a new editor with a 0.7.3 board repairs lost requests, a lost reply ends in the old timeout. USB and Bluetooth links use `repeatMs` 0.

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

Note: while a session is still open (MQTT editors send no BYE; the board ends it after 30 s of silence) a replayed request of that
session gets the byte-identical recorded answer again, nothing runs a second time, nothing new is produced.
