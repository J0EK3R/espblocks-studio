# _sched.py - cooperative-looking concurrency on top of MicroPython threads.
#
# Semantics mimicked from micro:bit fibers (see docs/architecture.md, decision D2):
#   * every `forever` body runs in its own worker thread and repeats until stop,
#   * pause() only blocks the calling thread (and notices a stop request within 20 ms),
#   * an event handler is never re-entered: while it runs, at most ONE further event is
#     remembered, more are dropped,
#   * the main thread becomes the "event pump" after the program text has run, polling the
#     inputs and the display; Ctrl-C (KeyboardInterrupt) there stops everything cleanly.
# Hard limit: MAX_WORKERS threads (each costs RAM on the ESP32).

import sys
import time
import _thread

MAX_WORKERS = 8
STACK_SIZE = 8192
PUMP_MS = 5

try:
    _thread.stack_size(STACK_SIZE)  # set once; some ports reject odd sizes
except Exception:
    pass


class Stopped(Exception):
    """Raised inside worker threads (from pause()) when the program is stopping."""


# one lock for all I2C traffic and NeoPixel writes
bus_lock = _thread.allocate_lock()
# serialises the lazy creation of hardware objects (imports are not thread safe)
init_lock = _thread.allocate_lock()
_state_lock = _thread.allocate_lock()
_stop = False
interrupted = False   # the pump ended because of Ctrl-C (a person is at the console), see boot.run
_workers = 0
_handlers = {}      # event key -> list of _Handler
_forevers = []     # forever bodies waiting for the pump to start them
_pollers = []       # callables run by the pump every PUMP_MS
_cleanups = []      # callables run on stop (switch outputs off)


def reset():
    """Forgets all registrations; used by the tests between programs."""
    global _stop, _workers, interrupted
    _stop = False
    interrupted = False
    _workers = 0
    _handlers.clear()
    del _forevers[:]
    del _pollers[:]
    del _cleanups[:]


def stopping():
    """True once stop() was requested."""
    return _stop


def add_poller(fn):
    """Registers fn() to be called by the pump (must be fast and rate-limit itself)."""
    if fn not in _pollers:
        _pollers.append(fn)


def add_cleanup(fn):
    """Registers fn() to be called when the program stops."""
    if fn not in _cleanups:
        _cleanups.append(fn)


def _print_exc(e):
    """Prints a traceback on MicroPython and on CPython (tests)."""
    if hasattr(sys, "print_exception"):
        sys.print_exception(e)
    else:  # pragma: no cover - CPython only
        import traceback
        traceback.print_exception(type(e), e, e.__traceback__)


def pause(ms):
    """Sleeps ms milliseconds in chunks of at most 20 ms, raising Stopped on stop."""
    ms = int(ms)
    end = time.ticks_add(time.ticks_ms(), ms)
    while True:
        if _stop:
            raise Stopped()
        left = time.ticks_diff(end, time.ticks_ms())
        if left <= 0:
            if ms <= 0:
                time.sleep_ms(1)  # pause(0) still yields to other threads
            return
        time.sleep_ms(left if left < 20 else 20)


def _worker_done():
    global _workers
    _state_lock.acquire()
    _workers -= 1
    _state_lock.release()


def _run(fn):
    """Thread entry: runs fn, reports errors, stops the program on a crash."""
    try:
        fn()
    except Stopped:
        pass
    except BaseException as e:  # a crashing task stops the whole program like a panic
        _print_exc(e)
        request_stop()
    _worker_done()


def spawn(fn):
    """Starts fn in a new worker thread. Returns False when the thread limit is reached."""
    global _workers
    _state_lock.acquire()
    if _workers >= MAX_WORKERS:
        _state_lock.release()
        print("espbits: too many parallel tasks (max %d)" % MAX_WORKERS)
        return False
    _workers += 1
    _state_lock.release()
    _thread.start_new_thread(_run, (fn,))
    return True


def forever(fn):
    """Registers a forever loop; it starts when the pump starts (after the main code)."""
    _forevers.append(fn)


def _forever_loop(fn):
    while True:
        fn()
        pause(1)  # yield and honour stop


class _Handler:
    """An event handler with its lazily started worker and a one-slot event queue."""

    def __init__(self, fn):
        self.fn = fn
        self.started = False
        self.sem = _thread.allocate_lock()  # locked = no event pending
        self.sem.acquire()

    def loop(self):
        """Worker body: wait for an event, run the handler, repeat."""
        while True:
            self.sem.acquire()
            if _stop:
                return
            self.fn()


def on(key, fn):
    """Registers fn as handler for the event key (e.g. ("btn", 1))."""
    _handlers.setdefault(key, []).append(_Handler(fn))


def fire(key):
    """Signals the event; starts the handler worker on first use."""
    for h in _handlers.get(key, ()):
        if not h.started:
            h.started = True
            if not spawn(h.loop):
                return
        if h.sem.locked():
            h.sem.release()  # wakes the worker or queues exactly one event


def request_stop():
    """Asks all threads to finish (safe to call from any thread)."""
    global _stop
    _stop = True
    for hs in _handlers.values():
        for h in hs:
            if h.sem.locked():
                h.sem.release()  # wake sleeping handler workers so they can exit


def stop():
    """Stops everything, waits briefly for the workers and switches outputs off."""
    request_stop()
    deadline = time.ticks_add(time.ticks_ms(), 400)
    # _workers is read without _state_lock on purpose: a stale value only makes this loop run
    # one more 5 ms round (single word read, safe under the MicroPython/CPython GIL).
    while _workers > 0 and time.ticks_diff(deadline, time.ticks_ms()) > 0:
        time.sleep_ms(5)
    for fn in _cleanups:
        try:
            fn()
        except Exception as e:
            _print_exc(e)


def in_background(fn):
    """Runs fn once in a worker thread right away."""
    spawn(fn)


def pump(duration_ms=None):
    """Event pump: starts the forever loops and polls inputs until stopped.

    duration_ms is only used by tests; the board runs until Ctrl-C or request_stop().
    """
    global interrupted
    for fn in _forevers:
        spawn(lambda f=fn: _forever_loop(f))
    del _forevers[:]
    start = time.ticks_ms()
    try:
        while not _stop:
            for p in _pollers:
                p()
            time.sleep_ms(PUMP_MS)
            if duration_ms is not None and time.ticks_diff(time.ticks_ms(), start) >= duration_ms:
                break
    except KeyboardInterrupt:
        interrupted = True
    finally:
        stop()
