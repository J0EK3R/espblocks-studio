# run_suite.py - runs the hardware cases on the machine the board is plugged into.
#
#   python run_suite.py                 all cases in order (the soak takes SOAK_MINUTES)
#   python run_suite.py list            list the case ids
#   python run_suite.py sensors ram     only the named groups / case ids (prefix match)
#
# A case is a function registered with @case(id, title, group). It reports through hwlib.RESULTS; an exception is a FAIL.
# The user's files on the board are saved before the first case and restored after the last one.
"""Case runner of the hardware suite."""
import importlib
import os
import sys
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config
import hwlib

CASES = []


def case(case_id, title, group):
    """Registers a case function."""
    def deco(fn):
        CASES.append((case_id, title, group, fn))
        return fn
    return deco


def load_cases():
    """Imports every cases/c*.py (they register themselves through this module)."""
    sys.modules["suite"] = sys.modules[__name__]
    d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases")
    for f in sorted(os.listdir(d)):
        if f.startswith("c") and f.endswith(".py"):
            importlib.import_module("cases." + f[:-3])


def selected(args):
    """Cases whose id or group starts with one of the arguments (all when none given)."""
    if not args:
        return [c for c in CASES if c[2] != "manual"]
    return [c for c in CASES if any(c[0].startswith(a) or c[2] == a for a in args)]


def main(argv):
    load_cases()
    if argv[:1] == ["list"]:
        for cid, title, group, _ in CASES:
            print("%-10s %-10s %s" % (cid, group, title))
        return 0
    todo = selected(argv)
    board = hwlib.Board()
    backup_dir = os.path.join(config.BENCH_DIR, "backup")
    saved = board.backup_files(backup_dir)
    hwlib.RESULTS.add("suite.backup", "INFO", "saved board files", files=saved)
    failed = 0
    try:
        for cid, title, group, fn in todo:
            t0 = time.time()
            print("=== %s: %s" % (cid, title), flush=True)
            try:
                fn(board)
            except Exception as e:
                failed += 1
                hwlib.RESULTS.add(cid, "FAIL", "exception: %s" % e, trace=traceback.format_exc()[-1500:])
            hwlib.RESULTS.add(cid + ".time", "INFO", "%.1f s" % (time.time() - t0))
    finally:
        board.restore_files(backup_dir, saved)
        hwlib.RESULTS.add("suite.restore", "INFO", "restored board files, removed test settings", files=saved)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
