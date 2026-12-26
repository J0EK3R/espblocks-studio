# conformance_run.py - runs a generated program on the fake hardware and prints its trace.
#
# Usage (MicroPython unix port, see test/conformance/run.js):
#   micropython conformance_run.py <program.py> <duration_ms> [script.json]
# The program text is the converter output WITHOUT header; this script adds the header the
# uploader adds on the board. `script.json` is a list of {"t": ms, "do": "press"|"release"|"touch"|"untouch", "arg": n}
# applied to the fake pins/touch pads at the given times while the event pump runs. The optional 4th
# argument is the board id (default iotbit); its pin table decides the fake button and touch GPIOs.
# Output: one line "TRACE:" followed by the JSON trace.

import sys
import json
import time

import support  # installs the fake machine/neopixel/network modules and time helpers
import fake_broker

program_path = sys.argv[1]
duration = int(sys.argv[2])
script = json.loads(open(sys.argv[3]).read()) if len(sys.argv) > 3 else []
board = sys.argv[4] if len(sys.argv) > 4 else "iotbit"

support.fresh()
import machine
from espbits import _sched, _trace, _umqtt

_umqtt.SocketTransport = lambda host, port: fake_broker.LoopbackBroker()   # MQTT programs talk to the loopback broker
import fake_espnow
from espbits import _enowcore
_enowcore._core = _enowcore.Core(fake_espnow.Air().add(b"\x02\x00\x00\x00\x00\x01"))   # Radio blocks talk to a fake ESP-NOW chip

cfg = __import__("espbits.boards." + board, None, None, ("x",))
BUTTON_PIN = {1: cfg.BUTTON_A, 2: cfg.BUTTON_B}
TOUCH_PIN = dict(enumerate(cfg.TOUCH_PINS))
IDLE_TOUCH, TOUCHED = (500, 800) if cfg.TOUCH_RISES else (500, 100)     # the S2 reading rises on touch
machine.TouchPad.values.update({p: IDLE_TOUCH for p in TOUCH_PIN.values()})

start = time.ticks_ms()
pending = sorted(script, key=lambda a: a["t"])


def apply_script():
    """Pump hook: applies due script actions to the fake hardware."""
    while pending and time.ticks_diff(time.ticks_ms(), start) >= pending[0]["t"]:
        a = pending.pop(0)
        if a["do"] == "press":
            machine.Pin.levels[BUTTON_PIN[a["arg"]]] = 0
        elif a["do"] == "release":
            machine.Pin.levels[BUTTON_PIN[a["arg"]]] = 1
        elif a["do"] == "touch":
            machine.TouchPad.values[TOUCH_PIN[a["arg"]]] = TOUCHED
        elif a["do"] == "untouch":
            machine.TouchPad.values[TOUCH_PIN[a["arg"]]] = IDLE_TOUCH


_sched.add_poller(apply_script)

source = "from espbits.api import *\nuse_board('%s')\n" % board + open(program_path).read()
exec(source, {})
_sched.pump(duration)
print("TRACE:" + json.dumps(_trace.sink))
