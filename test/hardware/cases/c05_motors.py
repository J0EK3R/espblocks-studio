# c05_motors.py - Super:bit servo and DC motor through the runtime, watched by a camera (judged by a person / the lead).
# Only runs when ESPB_HW_MOTOR (e.g. M1) AND ESPB_HW_SERVO (e.g. S1) are set: nothing moves otherwise. The camera
# ESPB_HW_MOTOR_CAMERA_URL is optional; its frames (about one per second, 2-3 s latency) are saved with timestamps.
"""Motor / servo case (group `motors`)."""
import os
import re

import suite
import hwlib
import config

R = hwlib.RESULTS


def _number(text, letter):
    """'M1' -> 1 (None when the text is not <letter><digit>)."""
    m = re.fullmatch(letter + r"([1-8])", text.strip().upper())
    return int(m.group(1)) if m else None


def _raw_zero(board):
    """Safety net on the host side: zero all 16 channels with raw I2C writes, whatever the board script did."""
    board.run(hwlib.BOARD_SELECT + (
        "import machine\ncfg = _board.cfg()\n"
        "i2c = machine.I2C(0, scl=machine.Pin(cfg.I2C_SCL), sda=machine.Pin(cfg.I2C_SDA), freq=400000)\n"
        "for ch in range(16):\n    i2c.writeto(cfg.SUPERBIT_ADDR, bytes((0x06 + 4 * ch, 0, 0, 0, 0)))\n"
        "print('@zeroed')\n"), timeout=30, check=False)


@suite.case("motors.sequence", "servo 90/0/180/90, motor +100, stop, -100, stop (camera frames, judged by a person)", "motors")
def motors(board):
    motor, servo = _number(config.HW_MOTOR, "M"), _number(config.HW_SERVO, "S")
    if not (motor and servo and motor <= 4):
        R.add("motors.sequence", "SKIP", "set ESPB_HW_MOTOR=M1..M4 and ESPB_HW_SERVO=S1..S8 to run the motor case")
        return
    code = open(os.path.join(os.path.dirname(__file__), "..", "board", "motors.py")).read()
    code = code.replace("__BOARD_ID__", config.BOARD_ID).replace("__MOTOR__", str(motor)).replace("__SERVO__", str(servo))
    steps = []
    grabber = hwlib.FrameGrabber(config.MOTOR_CAMERA_URL, "motors")

    def on_line(line, now):
        """Records the wall clock time of every step marker the board prints."""
        if line.startswith("@step "):
            steps.append((line[6:], round(now, 2)))

    grabber.start()
    error = None
    try:
        out = board.run_stream(code, on_line, timeout=100)
    except hwlib.BoardError as e:
        error, out = str(e), ""
    finally:
        _raw_zero(board)                    # all channels (0, 0) once more, also when the script died
        frames = grabber.stop()
    R.add("motors.sequence.steps", "INFO", "step markers (wall clock seconds); the camera lags 2-3 s", steps=steps)
    R.add("motors.sequence.frames", "INFO", "%d camera frames in shots/ (file, request start, download end)" % len(frames),
          frames=frames, errors=grabber.errors[:10])
    if error:
        R.add("motors.sequence", "FAIL", error)
    else:
        R.add("motors.sequence", "INFO", "sequence ran to the end and all channels were zeroed; judge the frames: servo 90/0/180/90, "
              "motor forward 7 s, stopped 6 s, reverse 7 s, stopped 6 s (a motor still turning in a 'stop' step = FAIL)", steps=len(steps))
