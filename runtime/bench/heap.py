# heap.py - free RAM of a board without and with the ESPBlocks runtime (espbits.api) imported.
#
# Run it like the benchmark: `mpremote connect <port> run runtime/bench/heap.py`; it prints one line `HEAP_RESULT {json}` and writes
# nothing to the board. It is a separate, tiny script on purpose: bench.py is large and its own compiled code would take about
# 15 KB of the heap that this script is meant to measure. Run it on a freshly reset board (no user program running).
# `plain` = gc.mem_free() after gc.collect(); `runtime` = the same after `from espbits import api` (None when the runtime is not on
# the board). The numbers feed the "free RAM" of the board cards (scripts/boards-docs.js).
import gc
import json
import sys


def measure():
    """Returns {'plain': bytes, 'runtime': bytes or None}."""
    gc.collect()
    plain = gc.mem_free()
    if "/lib" not in sys.path:
        sys.path.insert(0, "/lib")
    try:
        from espbits import api  # noqa: F401  (the import is the measurement)
    except ImportError:
        return {"plain": plain, "runtime": None}
    gc.collect()
    return {"plain": plain, "runtime": gc.mem_free()}


print("HEAP_RESULT " + json.dumps(measure()))
