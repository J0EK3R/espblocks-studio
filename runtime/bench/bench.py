# bench.py - speed and memory benchmark of ESPBlocks boards (pure MicroPython, no board library needed for the speed part).
#
# Run it on a board over the serial port, e.g. `mpremote connect <port> run runtime/bench/bench.py` (nothing is written to the
# board). It prints ONE result line that starts with `BENCH_RESULT ` followed by JSON; docs/boards/bench-results.json keeps
# the raw numbers and scripts/boards-docs.js turns them into the speed score of the board cards.
#
# Modes (first line of the script's `MODE`, or the argument of main()):
#   speed      four small kernels (integer loop, float loop, list / dict / string work, function and attribute calls). Every
#              kernel runs WARMUP + RUNS times; the median of the RUNS timings (microseconds) is the result, min and max give the
#              spread. (Free RAM is measured by heap.py: this script is large and its own code would take about 15 KB of the heap.)
#   mem_radio  free MicroPython heap and free ESP-IDF heap (where the radio drivers allocate) with the WiFi station interface active
#              (no network is joined), with Bluetooth active and with both in both orders (each step is guarded: a MemoryError
#              or OSError is a result, not a crash).
#   mem_radio_rt  the same with the ESPBlocks runtime (espbits.api) imported first.
#
# The score itself is computed from these numbers by scripts/boards-docs.js (reference board iot:bit = 100); the script only
# measures. Single core only: MicroPython runs the program on one core, the kernels never start a second thread.
# The radio must be off while the speed mode runs (the script switches WiFi and Bluetooth off and records what it found).

import gc
import sys

# Bump when a kernel or its iteration count changes: results of different versions must not be compared.
BENCH_VERSION = 1
# Number of timed runs per kernel and untimed warm-up runs before them.
RUNS = 5
WARMUP = 1
# Iteration counts per kernel (a score only compares equal counts).
N_INT = 100000
N_FLOAT = 100000
N_COLLECT = 1000
N_CALL = 50000
# Which mode runs when the file is executed directly.
MODE = "speed"


def make_clock():
    """Returns (now, elapsed): now() reads a microsecond counter, elapsed(start, end) is the difference in microseconds.

    MicroPython has time.ticks_us / ticks_diff; CPython (unit tests, dry runs) falls back to perf_counter_ns."""
    import time
    if hasattr(time, "ticks_us"):
        return time.ticks_us, time.ticks_diff
    return (lambda: time.perf_counter_ns() // 1000), (lambda end, start: end - start)


def median(values):
    """Median of a non-empty list of numbers (middle value, mean of the two middle values for an even count)."""
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) // 2


def timed_runs(fn, clock, runs=RUNS, warmup=WARMUP):
    """Runs fn() `warmup` times untimed and `runs` times timed; returns the list of timings in microseconds.

    The garbage collector runs before every call so that a collection in the middle of a run does not depend on the
    previous run."""
    now, elapsed = clock
    for _ in range(warmup):
        gc.collect()
        fn()
    out = []
    for _ in range(runs):
        gc.collect()
        start = now()
        fn()
        out.append(elapsed(now(), start))
    return out


def summarize(timings):
    """{'median': .., 'min': .., 'max': .., 'spread_pct': ..}: spread = (max - min) / median in percent, one decimal."""
    mid = median(timings)
    spread = (max(timings) - min(timings)) * 1000 // mid / 10 if mid else 0.0
    return {"median": mid, "min": min(timings), "max": max(timings), "spread_pct": spread}


# ---- kernels: every kernel is a function without arguments (iteration count bound through a closure) ----

def kernel_int(n):
    """Integer arithmetic: multiply, add, xor, shift, mask (values stay small integers on every port)."""
    def run():
        x = 1
        for i in range(n):
            x = ((x * 31 + i) ^ (x >> 3)) & 0xFFFFF
        return x
    return run


def kernel_float(n):
    """Floating point: multiply and add with a bounded value."""
    def run():
        x = 0.5
        for i in range(n):
            x = x * 0.999 + 0.001 * (i & 7)
        return x
    return run


def kernel_collections(n):
    """Lists, dicts and strings: append, index, format, dictionary insert and lookup of n items."""
    def run():
        items = []
        table = {}
        total = 0
        for i in range(n):
            text = "k%d" % i
            items.append(text)
            table[text] = i
        for i in range(n):
            total += table[items[i]] + len(items[i])
        return total
    return run


class _Counter:
    """Small object for the call kernel: one attribute and one method."""

    def __init__(self):
        self.value = 0

    def bump(self, step):
        """Adds step to the attribute and returns it."""
        self.value += step
        return self.value


def kernel_calls(n):
    """Function calls and attribute access: a method call and an attribute read per iteration."""
    def run():
        counter = _Counter()
        total = 0
        for i in range(n):
            counter.bump(i & 3)
            total += counter.value & 1
        return total
    return run


def kernels(scale=1):
    """The kernel table [(name, function, iterations)]; `scale` divides the counts (unit tests use a tiny run)."""
    return [
        ("int", kernel_int(N_INT // scale), N_INT // scale),
        ("float", kernel_float(N_FLOAT // scale), N_FLOAT // scale),
        ("collections", kernel_collections(N_COLLECT // scale), N_COLLECT // scale),
        ("calls", kernel_calls(N_CALL // scale), N_CALL // scale),
    ]


def run_speed(clock, scale=1, runs=RUNS, warmup=WARMUP):
    """Times all kernels; returns {'int': {median, min, max, spread_pct, iterations}, ...}."""
    result = {}
    for name, fn, iterations in kernels(scale):
        summary = summarize(timed_runs(fn, clock, runs, warmup))
        summary["iterations"] = iterations
        result[name] = summary
    return result


# ---- memory and machine facts ----

def free_heap():
    """Free heap in bytes after a collection (-1 where the port has no gc.mem_free)."""
    gc.collect()
    return gc.mem_free() if hasattr(gc, "mem_free") else -1


def runtime_heap():
    """Free heap with the ESPBlocks runtime (espbits.api) imported; None when the runtime is not on the board.

    This is the memory a user program really has. The import is the last thing the speed mode does with the heap."""
    if "/lib" not in sys.path:
        sys.path.insert(0, "/lib")
    try:
        from espbits import api  # noqa: F401  (the import is the measurement)
    except ImportError:
        return None
    return free_heap()


def machine_facts():
    """What the result must say about the board: MicroPython version, chip / port name, CPU frequency, flash size, radio state."""
    facts = {"python": sys.version.split(";")[-1].strip() if ";" in sys.version else sys.version, "platform": sys.platform}
    try:
        import os
        facts["machine"] = os.uname().machine
        facts["release"] = os.uname().release
    except (ImportError, AttributeError):
        pass
    try:
        import machine
        facts["freq_mhz"] = machine.freq() // 1000000
    except (ImportError, AttributeError):
        pass
    try:
        import esp
        facts["flash_bytes"] = esp.flash_size()
    except (ImportError, AttributeError):
        pass
    return facts


def radio_off():
    """Switches the station / access point interface and Bluetooth off; returns what was active before (the result records it)."""
    was = {"wifi_sta": False, "wifi_ap": False, "ble": False}
    try:
        import network
        for key, kind in (("wifi_sta", network.STA_IF), ("wifi_ap", network.AP_IF)):
            wlan = network.WLAN(kind)
            was[key] = bool(wlan.active())
            wlan.active(False)
    except (ImportError, AttributeError, OSError):
        pass
    try:
        import bluetooth
        ble = bluetooth.BLE()
        was["ble"] = bool(ble.active())
        ble.active(False)
    except (ImportError, AttributeError, OSError):
        pass
    return was


def idf_heap():
    """Free memory of the ESP-IDF heap (where the WiFi and Bluetooth drivers allocate): {'free': bytes, 'largest': bytes}.

    The MicroPython heap does not show what the radio drivers take, this one does. None where the port has no esp32.idf_heap_info."""
    try:
        import esp32
        regions = esp32.idf_heap_info(esp32.HEAP_DATA)
    except (ImportError, AttributeError, OSError):
        return None
    return {"free": sum(r[1] for r in regions), "largest": max(r[2] for r in regions)}


def _snapshot():
    """Free MicroPython heap and ESP-IDF heap right now."""
    return {"py_free": free_heap(), "idf": idf_heap()}


def _step(label, action, out):
    """Runs action() and stores a memory snapshot (or the error text) under `label`; MemoryError / OSError are results."""
    try:
        action()
        out[label] = _snapshot()
    except MemoryError:
        out[label] = "MemoryError"
    except Exception as e:  # noqa: BLE001  (any failure of a radio driver is a result of the test)
        out[label] = type(e).__name__ + ": " + str(e)


def _off(*interfaces):
    """Switches the given interfaces off, ignoring errors (switching off must not hide a result)."""
    for iface in interfaces:
        try:
            iface.active(False)
        except Exception:  # noqa: BLE001
            pass
    gc.collect()


def run_mem_radio():
    """Memory with WiFi (station interface only, no network is joined), Bluetooth and both active, in both orders.

    Every state starts from an inactive radio and is switched off again; a failure is recorded as text instead of raising."""
    out = {"idle": _snapshot()}
    sta = None
    ble = None
    try:
        import network
        sta = network.WLAN(network.STA_IF)
    except (ImportError, AttributeError):
        out["wifi"] = "unavailable"
    try:
        import bluetooth
        ble = bluetooth.BLE()
    except (ImportError, AttributeError):
        out["ble"] = "unavailable"
    if sta is not None:
        _step("wifi", lambda: sta.active(True), out)
        _off(sta)
    if ble is not None:
        _step("ble", lambda: ble.active(True), out)
        _off(ble)
    if sta is not None and ble is not None:
        _step("wifi_then_ble", lambda: (sta.active(True), ble.active(True)), out)
        _off(ble, sta)
        _step("ble_then_wifi", lambda: (ble.active(True), sta.active(True)), out)
        _off(sta, ble)
    out["after_off"] = _snapshot()
    return out


def main(mode=MODE):
    """Runs the mode and prints the single BENCH_RESULT line."""
    import json
    result = {"bench_version": BENCH_VERSION, "mode": mode, "facts": machine_facts()}
    if mode == "speed":
        result["radio_before"] = radio_off()
        result["kernels"] = run_speed(make_clock())
    elif mode in ("mem_radio", "mem_radio_rt"):
        if mode == "mem_radio_rt":
            result["heap_runtime"] = runtime_heap()      # the runtime stays imported: the numbers below are what a program gets
        result["heap"] = run_mem_radio()
    else:
        raise ValueError("unknown mode " + mode)
    print("BENCH_RESULT " + json.dumps(result))


if __name__ == "__main__":
    main()
