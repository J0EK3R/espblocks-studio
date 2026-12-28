# boot.py - started by /main.py after every power-up or reset.
#
# The wireless upload transports (Bluetooth, ESP-NOW; opt-in, see _xport.py) are started before anything else,
# also in safe mode. A board with /bridge.json is a radio stick: after the safe mode check it runs _bridge instead
# of the program.
#
# Safe mode: hold button B while the board starts and the uploaded program is NOT run,
# so a program that blocks the serial port can always be replaced. Otherwise /program.py
# is imported (its top level registers handlers and runs the "on start" code) and the
# main thread becomes the event pump until Ctrl-C.
#
# Wireless transports run in ONE background service thread (_xport.Runner). boot.run() never returns to the REPL
# while that thread runs: after the program ended it parks the main thread (the board still answers a wireless STOP
# or upload) until Ctrl-C, and it always stops the thread first. The reason: a soft reboot (Ctrl-D, how the editor
# restarts a board after a USB session) with a live service thread froze the iot:bit within a few reboots.

import sys
import machine
from espbits import _board, _sched


def safe_mode_requested():
    """True while button B is held (active low)."""
    pin = machine.Pin(_board.cfg().BUTTON_B, machine.Pin.IN, machine.Pin.PULL_UP)
    return pin.value() == 0


def start_transports():
    """Starts the wireless upload transports enabled by /<name>.json. Never raises: a radio problem must not stop the program."""
    try:
        from espbits import _xport
        _xport.start_all()
    except Exception as e:
        print("espbits: wireless upload not started:", e)


def bridge_config():
    """The parsed /bridge.json when this board is a radio stick, else None (also on any error)."""
    try:
        from espbits import _xport
        return _xport.load_config("bridge")
    except Exception:
        return None


def run_bridge(cfg):
    """Runs the radio stick role. Returns when it was left with EXIT; a failure only prints (the REPL stays usable)."""
    try:
        from espbits import _bridge
        _bridge.run(cfg)
    except Exception as e:
        print("espbits: radio stick stopped:", e)


def run():
    """Runs the uploaded program. Returns when the program stopped (and no wireless transport needs the board) or safe mode is active.

    The wireless service thread is always stopped before this function returns, so the REPL (and a Ctrl-D soft reboot
    of the editor) never meets a live background thread."""
    interrupted = True            # an exception (Ctrl-C while starting) counts as a person at the console
    try:
        interrupted = _run()
    finally:
        park(interrupted)


def park(interrupted):
    """Waits while a wireless transport runs (a board that is only waiting for an upload) and stops it afterwards."""
    try:
        from espbits import _xport
        _xport.park(interrupted)
    except ImportError:
        pass


def _run():
    """The boot sequence. Returns True when Ctrl-C ended the program, False otherwise."""
    safe = safe_mode_requested()
    stick = None if safe else bridge_config()
    if stick is None:
        start_transports()    # first, before the program fragments the heap; also in safe mode (wireless recovery)
    if safe:
        print("espbits: safe mode (button B held) - program not started")
        return False
    if stick is not None:
        run_bridge(stick)     # a stick does nothing else; after EXIT the REPL is free (flash / upload to the stick itself)
        return False
    try:
        __import__("program")
    except KeyboardInterrupt:
        _sched.stop()
        return True
    except Exception as e:
        sys.print_exception(e)
        _sched.stop()
        return False
    _sched.pump()
    return _sched.interrupted
