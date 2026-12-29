# ble_board_sim.py - the board side of the Bluetooth upload as a child process for the Node / Playwright tests.
#
# Runs the REAL runtime/espbits/_bleproto.py Session on a directory that plays the board's flash, with the REAL
# _xport.Hooks (so FINISH takes the same reset path as on a board: a service thread resets the chip, never the write handler).
# stdin = one record (u16 length + bytes) per write to the RX characteristic, stdout = bytes the board notifies.
# Like the ESP32 Bluetooth stack the simulation answers a write ("ACK" line on stderr) only AFTER the handler returned
# (task 232: the old simulation answered at once and so hid that a handler which resets the chip never answers its write).
# Hook calls go to stderr as "HOOK <name>" lines; the reset ends the process like a hard reset would.
# SIM_LEGACY_RESET=1 gives the behaviour of runtimes before 0.13.1 (sleep and reset inside the handler).
#
# usage: python3 -I ble_board_sim.py <runtime dir> <flash dir> <pin_hash hex> <salt> <board id>
import os
import sys
import time

runtime, flash, pin_hash, salt, board = sys.argv[1:6]
sys.path.insert(0, runtime)
sys.path.insert(0, os.path.join(runtime, "tests", "fakes"))
import fake_machine  # noqa: E402

# the chip: a hard reset ends this process (the test harness sees the link drop)
fake_machine.reset = lambda: os._exit(0)
sys.modules["machine"] = fake_machine
if not hasattr(time, "sleep_ms"):                      # CPython: the MicroPython time functions the runtime uses
    time.sleep_ms = lambda ms: time.sleep(ms / 1000)
    time.ticks_ms = lambda: int(time.monotonic() * 1000) & 0x3FFFFFFF
    time.ticks_add = lambda t, d: (t + d) & 0x3FFFFFFF
    time.ticks_diff = lambda a, b: ((a - b + 0x20000000) & 0x3FFFFFFF) - 0x20000000

from espbits import _bleproto as bp  # noqa: E402
from espbits import _xport  # noqa: E402


class Hooks(_xport.Hooks):
    """The board's hooks: the real ones, except that program control is only reported (there is no program here)."""

    def stop_program(self):
        sys.stderr.write("HOOK stop_program\n")
        sys.stderr.flush()

    def request_stop(self):
        sys.stderr.write("HOOK request_stop\n")
        sys.stderr.flush()

    def reset(self):
        sys.stderr.write("HOOK reset\n")
        sys.stderr.flush()
        if os.environ.get("SIM_LEGACY_RESET"):
            time.sleep(0.1)
            os._exit(0)
        super().reset()

    def free_mem(self):
        return 100000

    def board_id(self):
        return board

    def unique_id(self):
        return os.environ.get("SIM_UNIQUE_ID", "a1b2c3d4e5f6")


class IdleTransport:
    """Stands in for the radio transport of the service thread: the thread only has to run and reset the chip when asked."""
    name = "sim"

    def step(self, now):
        pass


def send(data):
    """Board -> host: raw bytes on stdout."""
    os.write(1, data)


_xport.start_runner([IdleTransport()])
session = bp.Session(send, bp.OsFs(flash), Hooks(board, flash), bytes.fromhex(pin_hash), salt)
session.set_mtu(int(os.environ.get("SIM_MTU", "185")))


def read_exactly(n):
    """n bytes from stdin (b"" at the end of the stream)."""
    out = b""
    while len(out) < n:
        chunk = os.read(0, n - len(out))
        if not chunk:
            return b""
        out += chunk
    return out


while True:
    head = read_exactly(2)                  # stdin = records: u16 length + the bytes of ONE write to the RX characteristic
    if not head:
        break
    data = read_exactly(head[0] | (head[1] << 8))
    session.feed(data)
    os.write(2, b"ACK\n")                  # the ATT write response of exactly this write: only now, the handler has returned
session.disconnect()
