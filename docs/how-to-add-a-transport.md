# How to add a transport (task 204)

A transport is one way to get the program onto the board and the console back (USB, Bluetooth, ESP-NOW radio; WiFi / MQTT
is next). Everything above the transport (runtime diff, file transfer, resume, console) is shared.

## Board side (`runtime/espbits/`)

1. Subclass `_xport.Transport` in a new `_<name>.py`: `start()`, `step()` (non blocking, called by the one service thread),
   `max_frame`, `connected`, `send_stream(data)`, `stop()`, and `create(cfg, root)` returning the instance or `None` when the
   config does not enable it.
2. Feed received bytes to a `_bleproto.Session` (`trusted=True` if the link is already authenticated and encrypted, e.g.
   through `_seccha.BoardChannel`; then one message = one whole frame) with the shared `Hooks`.
3. Register it in `_xport.py` (`register("<name>", lazy_factory)`) and add the name to `TRANSPORTS` of the boards that support it
   (`runtime/espbits/boards/*.py`). Boot starts every configured transport (`boot.start_transports`).
4. Config file `/<name>.json`, written over USB only. Never allow the transport to read or write config files.
5. Tests: a pytest module with a fake radio/link (see `runtime/tests/test_enow.py`, `fakes/`) and add it to `run_all.py`.

## Editor side (`editor/`)

1. Implement a `TransportPlugin` (`editor/transport/registry.ts`): `id`, `label`, `availability(env)` (ready / needs setup /
   unavailable + reason), `open(env, target, ui)` returning a `Connection` (`LinkConnection` wraps a `ProtocolLink` +
   `LinkFileStore`), optional `scan` for the target list.
2. A link is a `ProtocolLink` (framed protocol, ack waits, errors). Over a message pipe use `SecureChannelLink`
   (`editor/secure/channel.ts`).
3. Register it in `editor/transport/index.ts` (`registerBuiltinTransports`) and add the board capability to
   `editor/transport/board-transports.ts`.
4. Setup UI: a dialog like `editor/espnow/espnow-ui.ts`; the chooser (`chooser-ui.ts`) lists the transport automatically.
5. Tests: a node test with the real board code (see `test/webserial/enow_sim.*`), an e2e test, and hardware items in
   `docs/hardware-test.md`.

Examples to copy: ESP-NOW (`_enow.py`, `editor/espnow/`) for a link with a relay device, MQTT (`_wifiup.py`, `editor/mqtt/`) for a
connection oriented transport with presence, back-off and a shared WLAN.
