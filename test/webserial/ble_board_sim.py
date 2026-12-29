# ble_board_sim.py - the board side of the Bluetooth upload as a child process for the Node / Playwright tests.
#
# Runs the REAL runtime/espbits/_bleproto.py Session on a directory that plays the board's flash.
# stdin = bytes the host wrote to the RX characteristic, stdout = bytes the board notifies.
# Hook calls go to stderr as "HOOK <name>" lines; reset() ends the process like a hard reset would.
#
# usage: python3 -I ble_board_sim.py <runtime dir> <flash dir> <pin_hash hex> <salt> <board id>
import os
import sys
import time

runtime, flash, pin_hash, salt, board = sys.argv[1:6]
sys.path.insert(0, runtime)
from espbits import _bleproto as bp  # noqa: E402


class Hooks:
    """Board services; reset() terminates the process after the reply was flushed."""

    def stop_program(self):
        sys.stderr.write("HOOK stop_program\n")
        sys.stderr.flush()

    def request_stop(self):
        sys.stderr.write("HOOK request_stop\n")
        sys.stderr.flush()

    def reset(self):
        sys.stderr.write("HOOK reset\n")
        sys.stderr.flush()
        time.sleep(0.1)
        os._exit(0)

    def free_mem(self):
        return 100000

    def runtime_version(self):
        try:
            with open(flash + "/lib/espbits/VERSION") as f:
                return f.read().strip()
        except OSError:
            return ""

    def board_id(self):
        return board

    def unique_id(self):
        return os.environ.get("SIM_UNIQUE_ID", "a1b2c3d4e5f6")


def send(data):
    """Board -> host: raw bytes on stdout."""
    os.write(1, data)


session = bp.Session(send, bp.OsFs(flash), Hooks(), bytes.fromhex(pin_hash), salt)
session.set_mtu(int(os.environ.get("SIM_MTU", "185")))
while True:
    data = os.read(0, 4096)
    if not data:
        break
    session.feed(data)
session.disconnect()
