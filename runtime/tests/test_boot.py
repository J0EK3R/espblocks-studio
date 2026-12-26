# test_boot.py - boot sequence: safe mode with button B, normal start imports the program
# and then hands the main thread to the event pump.
import sys
import support


def _boot():
    """Fresh runtime with a recording pump and no cached `program` module."""
    support.fresh()
    sys.modules.pop("program", None)
    from espbits import boot, _sched, _trace
    _sched.pump = lambda duration_ms=None: _trace.rec("pump")
    return boot, _trace


def test_safe_mode_skips_program():
    boot, _trace = _boot()
    import machine
    machine.Pin.levels[2] = 0             # button B held
    boot.run()
    assert _trace.sink == []              # neither program nor pump


def test_normal_start_runs_program_then_pump():
    boot, _trace = _boot()
    boot.run()
    assert _trace.sink == [["program-ran"], ["pump"]]
