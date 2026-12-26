# mqtt_sim.py - the board side of the MQTT upload as ONE child process for the Node / Playwright tests.
#
# N target boards run the REAL _wifiup.MqttTransport + _umqtt (over a real TCP socket to test/helpers/mini-broker.js) +
# _seccha + _bleproto.Session, each on a directory that plays the flash. A reset (FINISH) restarts the target on the same
# flash like a power cycle. WiFi is a fake that is up at once.
#
# usage: python3 -I mqtt_sim.py <repo root> '<json config>'
#   config = {"port": <broker tcp port>, "host": "127.0.0.1" (optional: a real broker), "targets": [{"mac": "a1b2c3d4e5f6", "name": "Desk 3", "key": "<hex>", "flash": "<dir>",
#             "board": "iotbit", "root": "espblocks", "channel": "1a2b3c4d", "user": "", "pass": "", "boot_delay": 0}]}
# Control lines on stdin: "kill <mac>" (power off: the TCP connection is cut), "on <mac>" (power on again).
import json
import os
import select
import sys
import time

root, config = sys.argv[1], json.loads(sys.argv[2])
sys.path[:0] = [os.path.join(root, "runtime"), os.path.join(root, "runtime/tests/fakes")]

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
from espbits import _wifiup, _xport  # noqa: E402


class Target:
    """One simulated board: flash directory and transport."""

    def __init__(self, spec):
        self.spec = spec
        self.mac = bytes.fromhex(spec["mac"])
        self.restart = False
        self.off = False
        self.transport = None
        self.boot()

    def boot(self):
        """Power up on the same flash (the config file is rewritten like the editor wrote it over USB)."""
        spec = self.spec
        fake_machine.unique_id = lambda mac=self.mac: mac
        if self.transport is not None:
            self.transport.stop()
        cfg = {"enabled": True, "board": spec.get("board", "iotbit"), "name": spec["name"], "ssid": "home", "password": "pw",
               "host": config.get("host", "127.0.0.1"), "port": config["port"], "user": spec.get("user", ""), "pass": spec.get("pass", ""),
               "root": spec.get("root", "espblocks"), "channel": spec.get("channel", "1a2b3c4d"), "key": spec["key"]}
        with open(spec["flash"] + "/mqtt.json", "w") as f:
            json.dump(cfg, f)
        self.transport, self.host = _xport.start_one("mqtt", lambda c, r: _wifiup.MqttTransport(c), spec["flash"])
        self.restart = False


_xport._sleep_ms = lambda ms: None                      # the 300 ms before a reset: not needed here
targets = [Target(t) for t in config["targets"]]
current = [None]


def machine_reset():
    """FINISH: restart the target that is running right now."""
    if current[0] is not None:
        current[0].restart = True


fake_machine.reset = machine_reset
poller = select.poll()
poller.register(0, select.POLLIN)
buf = b""
fake_network.WLAN.instances[:] = []
while True:
    if poller.poll(2):
        data = os.read(0, 4096)
        if not data:
            break
        buf += data
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            cmd, _, mac = line.decode().partition(" ")
            for t in targets:
                if t.mac.hex() == mac.strip():
                    if cmd == "kill":
                        t.off = True
                        t.transport.stop()
                        t.transport.client = None
                    elif cmd == "on":
                        t.off = False
                        t.boot()
    now = time.ticks_ms()
    for t in targets:
        if t.off:
            continue
        current[0] = t
        t.transport.step(now)
    current[0] = None
    for t in targets:
        if t.restart:
            t.boot()
    time.sleep(0.002)
