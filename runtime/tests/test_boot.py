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


def _with_runner(running=True):
    """Puts a fake service thread (as _xport.start_runner leaves it) into the transport module."""
    from espbits import _xport

    class R:
        def __init__(self):
            self.running = running
            self.stopped = 0

        def stop(self, wait_ms=0):
            self.running = False
            self.stopped += 1
    _xport._runner = r = R()
    return _xport, r


def test_boot_parks_the_main_thread_while_a_wireless_transport_runs_and_stops_it_at_ctrl_c():
    boot, _trace = _boot()
    _xport, r = _with_runner()
    rounds = []

    def sleep(ms):
        rounds.append(ms)
        if len(rounds) == 3:
            raise KeyboardInterrupt                       # the editor's Ctrl-C before a USB session
    _xport._sleep_ms = sleep
    boot.run()
    assert _trace.sink == [["program-ran"], ["pump"]]
    assert len(rounds) == 3 and r.stopped == 1 and _xport._runner is None


def test_boot_stops_the_service_thread_at_once_after_a_console_ctrl_c_in_the_pump():
    boot, _trace = _boot()
    from espbits import _sched
    _xport, r = _with_runner()
    _sched.pump = lambda duration_ms=None: setattr(_sched, "interrupted", True)   # the pump saw Ctrl-C
    _xport._sleep_ms = lambda ms: (_ for _ in ()).throw(AssertionError("must not park"))
    boot.run()
    assert r.stopped == 1


def test_boot_stops_the_service_thread_when_ctrl_c_arrives_while_the_program_starts():
    boot, _trace = _boot()
    _xport, r = _with_runner()

    def interrupted_start():
        raise KeyboardInterrupt
    boot._run = interrupted_start                         # Ctrl-C inside start_transports or the program import
    _xport._sleep_ms = lambda ms: (_ for _ in ()).throw(AssertionError("must not park"))
    try:
        boot.run()
        raised = False
    except KeyboardInterrupt:
        raised = True                                     # still reaches the REPL like before
    assert raised and r.stopped == 1


def test_safe_mode_parks_too_so_a_wireless_recovery_still_works():
    boot, _trace = _boot()
    import machine
    machine.Pin.levels[2] = 0
    _xport, r = _with_runner()
    _xport._sleep_ms = lambda ms: (_ for _ in ()).throw(KeyboardInterrupt())
    boot.run()
    assert _trace.sink == [] and r.stopped == 1
