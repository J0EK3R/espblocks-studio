# test_bench.py - unit tests of runtime/bench/bench.py on CPython: median / spread maths, the timing loop with a fake clock,
# the kernels (they must be deterministic and fast with a tiny scale) and the guarded radio memory steps.
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "bench"))
import bench  # noqa: E402


class FakeClock:
    """Clock whose every reading advances by the next step of a script (microseconds)."""

    def __init__(self, steps):
        self.steps = list(steps)
        self.t = 0

    def now(self):
        """Returns the current fake time and then moves on by the next step."""
        value = self.t
        if self.steps:
            self.t += self.steps.pop(0)
        return value

    @staticmethod
    def elapsed(end, start):
        """Difference of two readings."""
        return end - start


def test_median_odd_even_and_unsorted():
    assert bench.median([5]) == 5
    assert bench.median([9, 1, 5]) == 5
    assert bench.median([4, 1, 3, 2]) == 2          # (2 + 3) // 2
    assert bench.median([10, 10, 10, 1000, 10]) == 10


def test_summarize_spread_in_percent():
    s = bench.summarize([100, 110, 105, 100, 120])
    assert s["median"] == 105 and s["min"] == 100 and s["max"] == 120
    assert s["spread_pct"] == 19.0                   # (120 - 100) / 105 = 19.04 %, one decimal, truncated
    assert bench.summarize([7, 7, 7])["spread_pct"] == 0.0


def test_timed_runs_skips_warmup_and_times_every_run():
    calls = []
    # now() is read twice per timed run; the first reading advances the clock by the run's duration (10, 20, 30 us)
    clock = FakeClock([10, 0, 20, 0, 30, 0])
    out = bench.timed_runs(lambda: calls.append(1), (clock.now, clock.elapsed), runs=3, warmup=2)
    assert len(calls) == 5                          # 2 warm-up + 3 timed
    assert out == [10, 20, 30]


def test_kernels_are_deterministic_and_fast_at_tiny_scale():
    for name, fn, iterations in bench.kernels(scale=1000):
        first, second = fn(), fn()
        assert first == second, name
        assert iterations > 0, name
    assert [k[0] for k in bench.kernels(1000)] == ["int", "float", "collections", "calls"]


def test_run_speed_reports_every_kernel_with_iterations():
    clock = FakeClock([5, 0] * 200)
    result = bench.run_speed((clock.now, clock.elapsed), scale=1000, runs=3, warmup=1)
    assert set(result) == {"int", "float", "collections", "calls"}
    assert result["int"]["iterations"] == bench.N_INT // 1000
    assert all(r["median"] == 5 for r in result.values())


def no_radio(monkeypatch):
    """Makes the radio modules unimportable (other tests install fakes of them in sys.modules)."""
    for name in ("network", "bluetooth", "esp32"):
        monkeypatch.setitem(sys.modules, name, None)


def test_main_prints_one_parseable_line(capsys, monkeypatch):
    no_radio(monkeypatch)
    bench.main("mem_radio")
    line = capsys.readouterr().out.strip().splitlines()[-1]
    assert line.startswith("BENCH_RESULT ")
    result = json.loads(line[len("BENCH_RESULT "):])
    assert result["mode"] == "mem_radio" and result["bench_version"] == bench.BENCH_VERSION
    assert result["heap"]["wifi"] == "unavailable"   # CPython has no network module
    assert result["heap"]["idle"]["idf"] is None     # nor the esp32 module


def test_step_records_errors_instead_of_raising():
    out = {}

    def boom():
        raise MemoryError()

    def refuse():
        raise OSError("no")
    bench._step("a", boom, out)
    bench._step("b", refuse, out)
    assert out["a"] == "MemoryError" and out["b"].startswith("OSError")


def test_unknown_mode_is_rejected():
    try:
        bench.main("nope")
    except ValueError:
        return
    raise AssertionError("no error")


def test_runtime_variant_records_the_runtime_heap(capsys, monkeypatch):
    no_radio(monkeypatch)
    bench.main("mem_radio_rt")
    line = capsys.readouterr().out.strip().splitlines()[-1]
    result = json.loads(line[len("BENCH_RESULT "):])
    assert "heap_runtime" in result and "heap" in result      # None on CPython: espbits.api is not on the path


def test_heap_script_prints_one_result_line(capsys, monkeypatch):
    import gc
    import runpy
    monkeypatch.setattr(gc, "mem_free", lambda: 123456, raising=False)     # CPython has no MicroPython heap statistics
    monkeypatch.setitem(sys.modules, "espbits", None)                      # the runtime counts as "not on the board"
    runpy.run_path(os.path.join(HERE, "..", "bench", "heap.py"), run_name="__main__")
    line = capsys.readouterr().out.strip().splitlines()[-1]
    assert line.startswith("HEAP_RESULT ")
    result = json.loads(line[len("HEAP_RESULT "):])
    assert result == {"plain": 123456, "runtime": None}
