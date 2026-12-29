# _xport.py - the transport framework of the wireless upload (docs/how-to-add-a-transport.md).
#
# A transport only moves opaque byte messages and reports connect / disconnect; the protocol (_bleproto.Session),
# the secure channel (_seccha) and the console tee (_console) are shared. This module provides
#   * `Transport`, the small base class a transport implements,
#   * a registry (`register`) of transports by name, with the built-in ones registered at the bottom,
#   * `start_all()`: for every registered transport that the board supports (TRANSPORTS in its pin table) and whose
#     /<name>.json is enabled: build the transport, one Session, wire the shared hooks and the console sink,
#   * `Runner`: ONE service thread that calls step() of all transports (RAM: one 8 KB stack instead of one each).
# Every start is wrapped in try/except: a radio problem must never stop the user's program.

import gc
import json
import time
import machine

from espbits import _bleproto, _console, _sched

STEP_MS = 5                   # pause between two rounds of the service thread
PARK_MS = 50                  # poll interval of park()
STOP_WAIT_MS = 1000           # how long stop() waits for the service thread to leave its loop
SERVICE_STACK = 16384         # stack of the service thread (bytes): the WiFi upload path is about 20 calls deep
MAX_STEP_ERRORS = 10          # a transport whose step() raised this often in a row is switched off

# indirection the tests replace (attributes of built-in modules cannot be assigned on the MicroPython unix port)
_sleep_ms = time.sleep_ms

try:
    ticks_ms = time.ticks_ms
except AttributeError:  # CPython
    def ticks_ms():
        """Milliseconds from a monotonic clock."""
        return int(time.monotonic() * 1000)


class Transport:
    """Base class of a transport plugin. Subclasses set the class attributes and override the methods."""

    name = ""                 # registry name; the config file is /<name>.json
    max_frame = 20            # largest whole protocol frame per message (or the BLE write size)
    trusted = False           # True = the transport authenticates the peer itself (secure channel), the PIN step is skipped
    window = _bleproto.WINDOW # DATA frames per acknowledge
    pin_key = b""             # non-trusted transports: the PIN key and its salt for the Session
    salt = ""

    def start(self, host):
        """Starts the radio / connection. `host` is the Host (session, hooks, sink). May raise: the caller isolates it."""
        raise NotImplementedError

    def step(self, now):
        """Non-blocking work of one service round (receive, timeouts, console). Called by the Runner thread."""

    def connected(self):
        """True while a peer is attached (program output is only forwarded then)."""
        return False

    def send_stream(self, data):
        """Sends one protocol frame (whole message). Returns True when handed to the medium."""
        return False

    def stop(self):
        """Switches the radio / connection off."""


class Hooks:
    """What the protocol session may ask of the board (one instance per transport, shared implementation)."""

    def __init__(self, board, root):
        self.board = board
        self.root = root

    def stop_program(self):
        """BEGIN: stop the running program and switch its outputs off."""
        _sched.stop()

    def request_stop(self):
        """STOP: Ctrl-C equivalent."""
        _sched.request_stop()

    def reset(self):
        """FINISH: hard reset shortly after the reply left the radio."""
        _sleep_ms(300)
        machine.reset()

    def free_mem(self):
        """Free heap in bytes."""
        gc.collect()
        return gc.mem_free()

    def runtime_version(self):
        """Content of /lib/espbits/VERSION or an empty string."""
        try:
            with open(self.root + "/lib/espbits/VERSION") as f:
                return f.read().strip()
        except OSError:
            return ""

    def board_id(self):
        """Board table name from the transport's config file."""
        return self.board

    def unique_id(self):
        """The factory id of this chip as 12 lower case hex digits (= the station MAC): the key the editor's device list merges on."""
        return "".join("%02x" % b for b in machine.unique_id())


class Host:
    """What a transport gets in start(): its protocol session, the board hooks and its console sink."""

    def __init__(self, session, hooks, sink):
        self.session = session
        self.hooks = hooks
        self.sink = sink


def drain_console(transport, host):
    """Sends queued program output as CONSOLE frames; output produced while nobody is connected is dropped."""
    sink = host.sink
    if not len(sink):
        return
    if not transport.connected():
        sink.clear()
        return
    step = max(1, transport.max_frame - 3)               # length(2) + type(1) of the frame
    while len(sink):
        data = sink.peek(step)
        if not host.session.console(data):
            break
        sink.drop(len(data))


# ---- registry ----
_registry = []                # (name, factory); factory(cfg, root) -> Transport or None


def register(name, factory):
    """Registers a transport. `factory(cfg, root)` gets the parsed /<name>.json and returns a Transport (or None = stay off)."""
    for i, (n, _) in enumerate(_registry):
        if n == name:
            _registry[i] = (name, factory)
            return
    _registry.append((name, factory))


def load_config(name, root=""):
    """The parsed /<name>.json or None when missing, broken or not enabled."""
    try:
        with open(root + "/" + name + ".json") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(cfg, dict) or not cfg.get("enabled"):
        return None
    return cfg


def board_transports(board):
    """The TRANSPORTS tuple of a board table (empty when the table does not exist)."""
    try:
        mod = __import__("espbits.boards." + board, None, None, ("x",))
    except ImportError:
        return ()
    return getattr(mod, "TRANSPORTS", ())


def start_one(name, factory, root=""):
    """Starts one transport when enabled and supported by the board. Returns (transport, host) or None."""
    cfg = load_config(name, root)
    if cfg is None or name not in board_transports(cfg.get("board", "iotbit")):
        return None
    transport = factory(cfg, root)
    if transport is None:
        return None
    hooks = Hooks(cfg.get("board", "iotbit"), root)
    session = _bleproto.Session(transport.send_stream, _bleproto.OsFs(root), hooks, transport.pin_key, transport.salt,
                                trusted=transport.trusted, max_frame=transport.max_frame, window=transport.window)
    sink = _console.Sink()
    host = Host(session, hooks, sink)
    gc.collect()                                          # a defragmented heap before a radio driver takes its share
    transport.start(host)
    _console.add_sink(sink)
    return transport, host


_started = []                 # the transports started by start_all (for busy_elsewhere)


def busy_elsewhere(me):
    """True while another transport has a connected peer (an upload or console session): a slow connect attempt of `me`
    would stall that session, because all transports share the service thread."""
    for t in _started:
        if t is not me and t.connected():
            return True
    return False


def start_all(root="", threaded=True):
    """Starts every enabled transport; one failing transport never stops the others. Returns the started transports."""
    started = []
    del _started[:]
    for name, factory in _registry:
        try:
            r = start_one(name, factory, root)
        except Exception as e:
            print("espbits: %s upload not started: %s" % (name, e))
            continue
        if r is not None:
            started.append(r[0])
    _started.extend(started)
    if started and threaded:
        start_runner(started)
    return started


def _hint(name, ble_json="/ble.json"):
    """Returns (and prints) the likely reason when WiFi upload fails on a board that also has Bluetooth upload on.

    Measured on a Fox:bit (ESP32 without PSRAM): with /ble.json present the WiFi driver finds no memory
    ("Expected to init 10 rx buffer, actual is 0") and the WiFi service ends up switched off."""
    if name != "mqtt":
        return None
    try:
        import os
        os.stat(ble_json)
    except OSError:
        return None
    msg = "espbits: WiFi upload may not fit in memory together with Bluetooth upload (/ble.json): switch one of them off"
    print(msg)
    return msg


class Runner:
    """The single service thread: calls step() of every transport until stopped."""

    def __init__(self, transports):
        self.transports = list(transports)
        self.errors = {}
        self.running = False
        self._alive = False          # the thread body is inside loop() (a started thread has not ended yet)

    def step_all(self):
        """One round over all transports (also used directly by the tests)."""
        now = ticks_ms()
        for t in list(self.transports):
            try:
                t.step(now)
                self.errors[t.name] = 0
            except Exception as e:
                n = self.errors.get(t.name, 0) + 1
                self.errors[t.name] = n
                if n == 1:
                    print("espbits: %s upload error: %s" % (t.name, e))
                    _hint(t.name)
                if n >= MAX_STEP_ERRORS:
                    self.transports.remove(t)
                    print("espbits: %s upload switched off" % t.name)

    def loop(self):
        """Thread body."""
        self._alive = True
        try:
            while self.running and self.transports:
                self.step_all()
                _sleep_ms(STEP_MS)
        finally:
            self._alive = False
            self.running = False     # also when the loop ended by itself (no transport left): park() must not wait for it

    def start(self):
        """Starts the thread; raises (with running / _alive cleared) when no thread can be started.

        The service loop goes deep (MQTT message -> secure channel -> protocol -> reply -> publish): the 8 KB default of _sched
        is too small for WiFi upload on a real ESP32 ("maximum recursion depth exceeded", task 224 bench). So the thread gets
        SERVICE_STACK. When that block is not available (fragmented heap, no PSRAM) the old default size is tried instead, but
        only for transports that are known to work with it (Bluetooth, radio); WiFi upload then reports a clear reason."""
        import _thread
        self.running = True
        self._alive = True           # set here as well: stop() right after start() must still wait for the thread
        try:
            try:
                self._spawn(_thread, SERVICE_STACK)
            except OSError as e:
                if any(t.name == "mqtt" for t in self.transports):
                    raise RuntimeError("not enough memory for the service thread (%d bytes) that WiFi upload needs: %s" % (SERVICE_STACK, e))
                self._spawn(_thread, None)
        except BaseException:
            self.running = False
            self._alive = False
            raise

    def _spawn(self, _thread, size):
        """start_new_thread with the stack size `size` (None = leave the default); the old size is always put back."""
        old = None
        if size is not None:
            try:
                old = _thread.stack_size(size)
            except (ValueError, OSError):
                pass                 # a port (or the CPython test harness) that rejects the size keeps the default
        try:
            _thread.start_new_thread(self.loop, ())
        finally:
            if old is not None:
                _thread.stack_size(old)

    def stop(self, wait_ms=STOP_WAIT_MS):
        """Ends the loop and waits until the thread has left it (at most wait_ms).

        A service thread that is still alive while the interpreter restarts (Ctrl-D soft reboot) can freeze the whole
        board: measured on the iot:bit with ESP-NOW enabled, the REPL did not come back after the 2nd to 5th soft reboot
        and never after the thread had been stopped first (docs/espnow-upload.md)."""
        self.running = False
        waited = 0
        while self._alive and waited < wait_ms:
            try:
                _sleep_ms(5)
            except KeyboardInterrupt:
                pass                 # a second Ctrl-C while waiting: the thread must still be gone before the REPL appears
            waited += 5


_runner = None


def start_runner(transports):
    """Starts the service thread for the given transports (once)."""
    global _runner
    r = Runner(transports)
    r.start()                        # raises when no thread can be started: _runner then stays None (park() returns at once)
    _runner = r
    return r


def stop_runner():
    """Stops the service thread (and forgets it) so that nothing runs in the background any more."""
    global _runner
    if _runner is not None:
        try:
            _runner.stop()
        finally:
            _runner = None           # forgotten even if the wait was cut short


def park(interrupted=False):
    """Keeps the main thread busy while the service thread runs, then stops that thread.

    Called when the program is over (or never started, safe mode): the board must still answer a wireless STOP / upload,
    so the main thread does not return to the REPL on its own. Ctrl-C (the way every USB session starts) ends the wait.
    The thread is always stopped before the REPL is reachable, because a soft reboot with a live thread can freeze the
    board. `interrupted` = Ctrl-C was already seen (the pump ended because of it): stop at once."""
    try:
        while not interrupted and _runner is not None and _runner.running:
            _sleep_ms(PARK_MS)
    except KeyboardInterrupt:
        pass
    stop_runner()


def _ble_factory(cfg, root):
    """Lazy import: the Bluetooth module is only loaded when /ble.json enables it."""
    from espbits import _ble
    return _ble.create(cfg, root)


def _enow_factory(cfg, root):
    """Lazy import: the ESP-NOW module is only loaded when /espnow.json enables it."""
    from espbits import _enow
    return _enow.create(cfg, root)


def _mqtt_factory(cfg, root):
    """Lazy import: the MQTT relay module is only loaded when /mqtt.json enables it."""
    from espbits import _wifiup
    return _wifiup.create(cfg, root)


register("ble", _ble_factory)            # BLE first: NimBLE wants an unfragmented heap
register("espnow", _enow_factory)
register("mqtt", _mqtt_factory)
