# test_sched.py - scheduler semantics: forever, pause, handler non-reentrancy, stop, limits.
import time
import support


def test_forever_loops_run_concurrently_and_stop():
    support.fresh()
    from espbits import _sched
    counts = [0, 0]

    def a():
        counts[0] += 1
        _sched.pause(5)

    def b():
        counts[1] += 1
        _sched.pause(5)

    _sched.forever(a)
    _sched.forever(b)
    _sched.pump(150)               # starts both loops, runs 150 ms, then stops them
    assert counts[0] > 5 and counts[1] > 5, counts
    snapshot = list(counts)
    time.sleep_ms(60)
    assert counts == snapshot      # nothing runs after stop()


def test_pause_blocks_only_the_caller():
    support.fresh()
    from espbits import _sched
    log = []

    def slow():
        _sched.pause(100)
        log.append("slow")

    def fast():
        log.append("fast")
        _sched.pause(1000)

    _sched.forever(slow)
    _sched.forever(fast)
    _sched.pump(60)
    assert log[0] == "fast" and "slow" not in log


def test_handler_is_not_reentered_and_queues_one_event():
    support.fresh()
    from espbits import _sched
    runs = []

    def handler():
        runs.append(1)
        _sched.pause(60)

    _sched.on("k", handler)
    _sched.fire("k")
    assert support.wait_for(lambda: len(runs) >= 1)   # the handler is now running
    for _ in range(4):
        _sched.fire("k")           # 1st of these is queued, the other three are dropped
    time.sleep_ms(250)
    assert len(runs) == 2, runs
    _sched.stop()


def test_worker_limit_is_enforced():
    support.fresh()
    from espbits import _sched
    started = []

    def blocker():
        started.append(1)
        _sched.pause(300)

    ok = 0
    for _ in range(_sched.MAX_WORKERS + 2):
        if _sched.spawn(blocker):
            ok += 1
    assert ok == _sched.MAX_WORKERS
    _sched.stop()


def test_crashing_task_stops_the_program():
    support.fresh()
    from espbits import _sched

    def boom():
        raise ValueError("boom")

    _sched.in_background(boom)
    assert support.wait_for(_sched.stopping)
    _sched.stop()


def test_cleanup_runs_on_stop():
    support.fresh()
    from espbits import _sched
    done = []
    _sched.add_cleanup(lambda: done.append(1))
    _sched.stop()
    assert done == [1]
