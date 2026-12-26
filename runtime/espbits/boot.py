# boot.py - started by /main.py after every power-up or reset.
#
# BLE upload (opt-in, see _ble.py) is started before anything else, also in safe mode.
#
# Safe mode: hold button B while the board starts and the uploaded program is NOT run,
# so a program that blocks the serial port can always be replaced. Otherwise /program.py
# is imported (its top level registers handlers and runs the "on start" code) and the
# main thread becomes the event pump until Ctrl-C.

import sys
import machine
from espbits import _board, _sched


def safe_mode_requested():
    """True while button B is held (active low)."""
    pin = machine.Pin(_board.cfg().BUTTON_B, machine.Pin.IN, machine.Pin.PULL_UP)
    return pin.value() == 0


def start_ble():
    """Starts the Bluetooth upload service when /ble.json enables it. Never raises: a radio problem must not stop the program."""
    try:
        from espbits import _ble
        _ble.start()
    except Exception as e:
        print("espbits: Bluetooth upload not started:", e)


def run():
    """Runs the uploaded program. Returns when the program stopped or safe mode is active."""
    start_ble()               # first, before the program fragments the heap; also in safe mode (wireless recovery)
    if safe_mode_requested():
        print("espbits: safe mode (button B held) - program not started")
        return
    try:
        __import__("program")
    except KeyboardInterrupt:
        _sched.stop()
        return
    except Exception as e:
        sys.print_exception(e)
        _sched.stop()
        return
    _sched.pump()
