# enow_sim.py - the board side of the ESP-NOW upload as ONE child process for the Node / Playwright tests.
#
# It runs, on a fake ESP-NOW air (runtime/tests/fakes/fake_espnow.py):
#   * a radio stick: the REAL runtime/espbits/_bridge.py Bridge, its serial side is this process' stdin / stdout,
#   * N target boards: the REAL _enow.EspNowTransport + _seccha + _bleproto.Session on a directory that plays the flash.
# A reset (FINISH) restarts the target on the same flash like a power cycle. Faults on the air are configured through
# the JSON config: lose / duplicate / corrupt the n-th secure message to a target ("lose": [3, 4]).
#
# usage: python3 -I enow_sim.py <repo root> '<json config>'
#   config = {"targets": [{"mac": "a1b2c3d4e5f6", "name": "Desk 3", "key": "<hex>", "channel": 6, "flash": "<dir>", "board": "iotbit"}],
#             "lose": [], "duplicate": [], "corrupt": [], "rfchan": 1}
import json
import os
import select
import sys
import time

root, config = sys.argv[1], json.loads(sys.argv[2])
sys.path[:0] = [os.path.join(root, "runtime"), os.path.join(root, "runtime/tests/fakes")]

# MicroPython's time / gc extras and the fake hardware modules the runtime imports (as in runtime/tests/support.py)
if not hasattr(time, "sleep_ms"):
    time.sleep_ms = lambda ms: time.sleep(ms / 1000)
    time.ticks_ms = lambda: int(time.monotonic() * 1000) & 0x3FFFFFFF
    time.ticks_add = lambda t, d: (t + d) & 0x3FFFFFFF
    time.ticks_diff = lambda a, b: ((a - b + 0x20000000) & 0x3FFFFFFF) - 0x20000000
import gc  # noqa: E402
if not hasattr(gc, "mem_free"):
    gc.mem_free = lambda: 100000
import fake_machine  # noqa: E402
import fake_network  # noqa: E402
sys.modules["machine"] = fake_machine
sys.modules["network"] = fake_network
import fake_espnow  # noqa: E402
from espbits import _bridge, _enow, _enowcore, _xport  # noqa: E402

air = fake_espnow.Air()
sent = [0]
replied = [0]
if config.get("oldBoard"):
    # a board of release 0.7.3: it drops a repeated request without sending the answer again
    from espbits import _seccha
    _seccha.BoardChannel._resend = lambda self, slot, seq: None
drop_next_reply = [False]
if config.get("loseFinishReply") or config.get("deadAfterFinish"):
    # the reply to FINISH never reaches the stick (the board restarts 300 ms later and cannot answer repeats);
    # `deadAfterFinish`: and the board does not come back at all
    from espbits import _bleproto
    _finish_orig = _bleproto.Session._finish
    finish_seen = []

    def _finish_lossy(self, p):
        drop_next_reply[0] = not finish_seen          # only the first FINISH loses its reply
        finish_seen.append(1)
        _finish_orig(self, p)
    _bleproto.Session._finish = _finish_lossy


def air_filter(src, dst, data):
    """Applies the configured faults (`lose` / `duplicate` / `corrupt` towards a target, `loseReply` from a target) to secure messages that go to a target (kind MSG, after the handshake counted too)."""
    if len(data) > 2 and data[0] == 0xE5 and data[1] == 3 and dst != fake_espnow.BROADCAST and src == stick_radio.mac:
        n = sent[0] = sent[0] + 1
        if n in config.get("lose", []):
            return []
        if n in config.get("duplicate", []):
            return [data, data]
        if n in config.get("corrupt", []):
            bad = bytearray(data)
            bad[-1] ^= 0x55
            return [bytes(bad)]
    if len(data) > 2 and data[0] == 0xE5 and data[1] == 3 and src != stick_radio.mac:
        if drop_next_reply[0]:
            drop_next_reply[0] = False
            return []
        n = replied[0] = replied[0] + 1                  # secure messages from a board to the stick (HS2 is number 1)
        if n in config.get("loseReply", []):
            return []
    return [data]


air.filter = air_filter
stick_radio = air.add(bytes.fromhex("0102030405ff"), channel=1)
stick_core = _enowcore.Core(stick_radio)
stick_core.ensure(config.get("rfchan", 1))


class Target:
    """One simulated board: flash directory, radio, transport."""

    def __init__(self, spec):
        self.spec = spec
        self.mac = bytes.fromhex(spec["mac"])
        self.boot()

    def boot(self):
        """Power up: a fresh radio and transport on the same flash (the config file is rewritten like boot.py would read it)."""
        spec = self.spec
        old = getattr(self, "radio", None)
        if old in air.radios:
            air.radios.remove(old)
        self.radio = air.add(self.mac, channel=spec.get("channel", 1))
        core = _enowcore.Core(self.radio)
        with open(spec["flash"] + "/espnow.json", "w") as f:
            json.dump({"enabled": True, "board": spec.get("board", "iotbit"), "name": spec["name"], "key": spec["key"], "rfchan": spec.get("channel", 1)}, f)
        self.transport, self.host = _xport.start_one("espnow", lambda cfg, r: _enow.EspNowTransport(cfg, core), spec["flash"])
        self.restart = False


_xport._sleep_ms = lambda ms: None                      # the 300 ms before a reset: not needed here
_enow._urandom = lambda n: bytes(n)                      # no beacon jitter: deterministic
targets = [Target(t) for t in config["targets"]]
current = [None]


def machine_reset():
    """FINISH: restart the target that is running right now."""
    if current[0] is not None:
        current[0].restart = True


fake_machine.reset = machine_reset


def step_targets():
    """One service round of every target (the Runner thread of a real board)."""
    now = time.ticks_ms()
    for t in targets:
        current[0] = t
        t.transport.step(now)
    current[0] = None
    for t in targets:
        if t.restart:
            if config.get("deadAfterFinish"):
                air.radios.remove(t.radio)                # the board never comes back
                targets.remove(t)
                break
            t.boot()


def sleep(ms):
    """The stick's wait loop: let the targets run meanwhile."""
    end = time.monotonic() + ms / 1000
    while time.monotonic() < end:
        step_targets()
        time.sleep(0.001)


_bridge._sleep_ms = sleep
bridge = _bridge.Bridge(stick_core, lambda b: (os.write(1, b)), "sim")
poller = select.poll()
poller.register(0, select.POLLIN)
while True:
    if poller.poll(2):
        data = os.read(0, 4096)
        if not data:
            break
        bridge.feed(data)
    step_targets()
    bridge.pump()
