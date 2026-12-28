# c01_basics.py - identity, bus scan and the sensors of the Fox:bit with the runtime from the editor (bus reads only).
"""Basic hardware checks: chip, flash, I2C addresses, sensors, LEDs, RAM."""
import suite
import hwlib
import config

R = hwlib.RESULTS


@suite.case("basics.identity", "MicroPython, flash size, files, free RAM", "basics")
def identity(board):
    v = board.values(board.run_file("identity.py"))
    R.add("basics.identity", "PASS" if v["uname"].startswith("MicroPython") or "micropython" in v["uname"].lower() or "ESP32" in v["uname"] else "FAIL", v["uname"], **v)
