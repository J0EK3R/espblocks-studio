# hwlib.py - helpers of the hardware test suite: board access over the USB serial port (mpremote, pyserial), camera
# snapshots, result recording and the file backup / restore of the board. Runs on the machine the board is plugged into.
"""Board, camera and result helpers for the hardware tests."""
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import urllib.request

import config

os.makedirs(os.path.join(config.OUT_DIR, "shots"), exist_ok=True)
os.makedirs(os.path.join(config.OUT_DIR, "logs"), exist_ok=True)

# Files the user owns on the board; saved before the suite and restored afterwards.
USER_FILES = ("ble.json", "program.py", "main.py", "boot.py")
# Test settings that must not survive a run (a WiFi password lives in mqtt.json).
TEST_FILES = ("mqtt.json", "espnow.json", "bridge.json")


def venv_bin(name):
    """Path of a tool of the bench venv (mpremote, esptool)."""
    return os.path.join(config.VENV, "bin", name)


SECRETS = []          # strings (WiFi name and password) that must never reach a log or a result line


def scrub(text):
    """Replaces every registered secret in `text` by ***."""
    for s in SECRETS:
        if s:
            text = text.replace(s, "***")
    return text


def wifi_creds():
    """(ssid, password) from config.WIFI_CONF or None; both are registered for scrubbing."""
    try:
        with open(config.WIFI_CONF) as f:
            kv = dict(line.strip().split("=", 1) for line in f if "=" in line)
    except OSError:
        return None
    if not kv.get("ssid"):
        return None
    SECRETS.extend([kv["ssid"], kv.get("password", "")])
    return kv["ssid"], kv.get("password", "")


class Results:
    """Appends one JSON line per check to results.jsonl and prints it."""

    def __init__(self):
        self.path = os.path.join(config.OUT_DIR, "results.jsonl")

    def add(self, case, status, detail="", **data):
        """Records a result. status is PASS, FAIL, SKIP or INFO; data holds measured numbers."""
        rec = {"t": time.strftime("%Y-%m-%d %H:%M:%S"), "case": case, "status": status, "detail": detail, "data": data}
        line = scrub(json.dumps(rec))
        with open(self.path, "a") as f:
            f.write(line + "\n")
        print(scrub("%-5s %-28s %s %s" % (status, case, detail, json.dumps(data) if data else "")), flush=True)


RESULTS = Results()

# Board-side code that selects the board under test; MUST come first in every script that touches board pins
# (the runtime default is the iot:bit, which gave wrong IMU / light readings on the Fox:bit).
BOARD_SELECT = "from espbits import _board\n_board.use(%r)\n" % config.BOARD_ID


class Camera:
    """Camera snapshots of the board front (optional)."""

    @staticmethod
    def available():
        return bool(config.CAMERA_URL)

    @staticmethod
    def snap(name):
        """Saves a snapshot to <out>/shots/<name>.jpg and returns its path (None without a camera)."""
        if not config.CAMERA_URL:
            return None
        time.sleep(1.5)                                   # the stream lags behind
        path = os.path.join(config.OUT_DIR, "shots", name + ".jpg")
        with urllib.request.urlopen(config.CAMERA_URL, timeout=25) as r, open(path, "wb") as f:
            f.write(r.read())
        return path


class FrameGrabber:
    """Background thread that saves one camera frame about every `interval` seconds while a long board script runs.

    Every frame is stored as shots/<prefix>_<nnn>.jpg; `frames` lists (file, wall clock seconds at the request start,
    seconds at the end of the download) so that a person can match them to the step markers (the camera itself lags
    2-3 s behind reality). Failures of single downloads are recorded, not raised.
    """

    def __init__(self, url, prefix, interval=1.0):
        self.url, self.prefix, self.interval = url, prefix, interval
        self.frames, self.errors = [], []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def start(self):
        """Starts grabbing (no-op without a URL)."""
        if self.url:
            self._thread.start()

    def stop(self):
        """Stops the thread after the current download and returns the frame list."""
        self._stop.set()
        if self.url:
            self._thread.join(timeout=40)
        return self.frames

    def _loop(self):
        n = 0
        while not self._stop.is_set():
            began = time.time()
            path = os.path.join(config.OUT_DIR, "shots", "%s_%03d.jpg" % (self.prefix, n))
            try:
                with urllib.request.urlopen(self.url, timeout=10) as r, open(path, "wb") as f:
                    f.write(r.read())
                self.frames.append((os.path.basename(path), round(began, 2), round(time.time(), 2)))
                n += 1
            except Exception as e:                      # a missed frame must not end the motor test
                self.errors.append("%.1f %s" % (began, e))
            self._stop.wait(max(0.0, self.interval - (time.time() - began)))


class BoardError(Exception):
    """A command on the board failed or timed out."""


class Board:
    """The one board under test. Never opens any port but config.PORT."""

    def __init__(self, port=None):
        self.port = port or config.PORT

    # ---- scripts / REPL -------------------------------------------------------------------------------------------
    def run(self, code, timeout=60, check=True):
        """Runs MicroPython source on the board (raw REPL through mpremote) and returns its stdout. A running program is interrupted."""
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as f:
            f.write(code)
        try:
            p = subprocess.run([venv_bin("mpremote"), "connect", self.port, "resume", "run", f.name], capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise BoardError("timeout after %s s running a script" % timeout)
        finally:
            os.unlink(f.name)
        out = scrub(p.stdout + p.stderr)
        if check and (p.returncode != 0 or "Traceback" in out):
            raise BoardError("script failed:\n" + out[-1500:])
        return out

    def run_stream(self, code, on_line, timeout=120):
        """Like run(), but calls on_line(text, wall_clock_seconds) for every output line while the script is running.

        Used when the host must know WHEN a step of a board script happened (camera frames are matched to it).
        Returns the whole output; raises BoardError on a traceback or timeout (the process is killed then).
        """
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as f:
            f.write(code)
        env = dict(os.environ, PYTHONUNBUFFERED="1")    # mpremote must not hold lines back in a pipe buffer
        p = subprocess.Popen([venv_bin("mpremote"), "connect", self.port, "resume", "run", f.name],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
        timer = threading.Timer(timeout, p.kill)
        timer.start()
        lines = []
        try:
            for line in p.stdout:
                lines.append(line)
                on_line(line.rstrip("\n"), time.time())
            p.wait()
        finally:
            timer.cancel()
            os.unlink(f.name)
        out = scrub("".join(lines))
        if p.returncode != 0 or "Traceback" in out:
            raise BoardError("script failed or timed out:\n" + out[-1500:])
        return out

    def run_file(self, name, timeout=60, check=True):
        """Runs a script of test/hardware/board/."""
        with open(os.path.join(os.path.dirname(__file__), "board", name)) as f:
            return self.run(f.read().replace("__BOARD_ID__", config.BOARD_ID), timeout, check)

    def values(self, text):
        """Parses lines of the form `KEY {json}` printed by board scripts into a dict."""
        out = {}
        for m in re.finditer(r"^@(\w+) (.*)$", text, re.M):
            try:
                out[m.group(1)] = json.loads(m.group(2))
            except ValueError:
                out[m.group(1)] = m.group(2)
        return out

    # ---- files ----------------------------------------------------------------------------------------------------
    def cp_from(self, remote, local):
        subprocess.run([venv_bin("mpremote"), "connect", self.port, "resume", "fs", "cp", ":" + remote, local], check=True, capture_output=True, timeout=60)

    def cp_to(self, local, remote):
        subprocess.run([venv_bin("mpremote"), "connect", self.port, "resume", "fs", "cp", local, ":" + remote], check=True, capture_output=True, timeout=60)

    def rm(self, remote):
        subprocess.run([venv_bin("mpremote"), "connect", self.port, "resume", "fs", "rm", ":" + remote], capture_output=True, timeout=60)

    def listdir(self, path="/"):
        out = self.run("import os\nprint(sorted(os.listdir(%r)))" % path)
        return eval(out.strip().splitlines()[-1])

    def backup_files(self, directory):
        """Saves the user's files to `directory` (0700) and returns the list of saved names."""
        os.makedirs(directory, mode=0o700, exist_ok=True)
        present = self.listdir("/")
        saved = []
        for name in USER_FILES:
            if name in present:
                self.cp_from("/" + name, os.path.join(directory, name))
                saved.append(name)
        return saved

    def restore_files(self, directory, saved):
        """Puts the saved files back, removes test settings and restarts the board."""
        for name in TEST_FILES:
            self.rm("/" + name)
        for name in saved:
            self.cp_to(os.path.join(directory, name), "/" + name)
        self.hard_reset()

    def boot_with(self, program, files=None, remove=(), seconds=15):
        """Installs `program` as /program.py (plus extra files {name: text}, minus `remove`), restarts the board and returns what it printed."""
        import tempfile
        for name in remove:
            self.rm("/" + name)
        for name, text in dict(files or {}, **{"program.py": program}).items():
            with tempfile.NamedTemporaryFile("w", suffix=".tmp", delete=False) as f:
                f.write(text)
            try:
                self.cp_to(f.name, "/" + name)
            finally:
                os.unlink(f.name)
        return self.listen(seconds, reset=True)

    # ---- reset / serial ---------------------------------------------------------------------------------------------
    def hard_reset(self):
        """Resets the chip through the auto reset circuit (RTS = EN, DTR = GPIO0) into the normal boot."""
        s = self._open(rts=True)
        time.sleep(0.15)
        s.rts = False
        s.close()

    def _open(self, rts=False, timeout=0.2):
        """Opens the port with DTR low and RTS as given BEFORE open(), so that opening does not reset the board by accident."""
        import serial
        s = serial.Serial()
        s.port, s.baudrate, s.timeout = self.port, 115200, timeout
        s.dtr, s.rts = False, rts
        s.open()
        return s

    def listen(self, seconds, reset=False):
        """Reads the console passively for `seconds` (optionally after a hard reset) and returns the text."""
        s = self._open(rts=reset)
        if reset:
            time.sleep(0.15)
            s.rts = False
        end = time.time() + seconds
        buf = b""
        while time.time() < end:
            buf += s.read(4096)
        s.close()
        return scrub(buf.decode("utf-8", "replace"))
