# test_xport.py - the transport framework: registry, config gating, board gating, shared hooks, console sinks, Runner.
import json
import support
from espbits_test_helpers import tmp_root


def _fresh():
    support.fresh()
    from espbits import _xport, _console
    _console.reset()
    del _xport._registry[:]
    return _xport, _console


class Fake:
    """A transport that records what the framework does with it."""

    def __init__(self, name="fake"):
        self.name = name
        self.max_frame = 50
        self.trusted = True
        self.window = 4
        self.pin_key = b""
        self.salt = ""
        self.sent = []
        self.steps = 0
        self.started = None
        self.link = True
        self.fail = None

    def start(self, host):
        self.started = host

    def step(self, now):
        self.steps += 1
        if self.fail:
            raise self.fail

    def connected(self):
        return self.link

    def send_stream(self, data):
        self.sent.append(bytes(data))
        return True


def _config(root, name, **kw):
    cfg = {"enabled": True, "board": "iotbit"}
    cfg.update(kw)
    with open(root + "/" + name + ".json", "w") as f:
        f.write(json.dumps(cfg))


def test_registry_starts_only_enabled_transports_the_board_supports():
    _xport, _ = _fresh()
    root = tmp_root()
    a, b, c = Fake("ble"), Fake("espnow"), Fake("other")
    _xport.register("ble", lambda cfg, r: a)
    _xport.register("espnow", lambda cfg, r: b)
    _xport.register("other", lambda cfg, r: c)
    _config(root, "ble")
    _config(root, "other")                          # enabled, but not in the board's TRANSPORTS
    _config(root, "espnow", enabled=False)
    started = _xport.start_all(root, threaded=False)
    assert started == [a] and a.started is not None and b.started is None and c.started is None


def test_webbit_board_has_no_ble_transport():
    _xport, _ = _fresh()
    root = tmp_root()
    a = Fake("ble")
    _xport.register("ble", lambda cfg, r: a)
    _config(root, "ble", board="webbitv2")
    assert _xport.start_all(root, threaded=False) == []


def test_factory_returning_none_and_raising_are_isolated():
    _xport, _ = _fresh()
    root = tmp_root()
    good = Fake("espnow")

    def boom(cfg, r):
        raise RuntimeError("x")
    _xport.register("ble", boom)
    _xport.register("espnow", lambda cfg, r: good)
    _config(root, "ble")
    _config(root, "espnow")
    assert _xport.start_all(root, threaded=False) == [good]
    _xport.register("ble", lambda cfg, r: None)
    assert [t.name for t in _xport.start_all(root, threaded=False)] == ["espnow"]


def test_session_is_built_from_the_transport_attributes_and_hooks_are_shared():
    _xport, _ = _fresh()
    root = tmp_root()
    t = Fake("ble")
    _xport.register("ble", lambda cfg, r: t)
    _config(root, "ble")
    _xport.start_all(root, threaded=False)
    s = t.started.session
    assert s.trusted and s.max_frame == 50 and s.window == 4 and s.authed
    assert t.started.hooks.board_id() == "iotbit" and t.started.hooks.runtime_version() == ""
    assert t.started.hooks.free_mem() > 0
    assert t.started.hooks.unique_id() == "a1b2c3d4e5f6"      # 12 hex digits of machine.unique_id(): the editor's device key
    s.feed(b"\x01\x00\x30")                          # PING
    assert t.sent == [b"\x01\x00\xb0"]


def test_console_goes_through_the_sink_and_is_dropped_without_a_peer():
    _xport, console = _fresh()
    root = tmp_root()
    t = Fake("ble")
    _xport.register("ble", lambda cfg, r: t)
    _config(root, "ble")
    _xport.start_all(root, threaded=False)
    tee = console._Tee()
    tee.write(b"hello")
    _xport.drain_console(t, t.started)
    assert t.sent == [b"\x06\x00\xc0hello"]
    t.sent[:] = []
    t.link = False
    tee.write(b"nobody listens")
    _xport.drain_console(t, t.started)
    assert t.sent == [] and len(t.started.sink) == 0
    t.link = True
    tee.write(b"y" * 120)                            # larger than max_frame: several CONSOLE frames
    _xport.drain_console(t, t.started)
    assert len(t.sent) == 3 and all(len(m) <= 50 for m in t.sent)


def test_sink_keeps_only_the_newest_bytes():
    _xport, console = _fresh()
    sink = console.Sink(cap=10)
    sink.put(b"0123456789abc")
    assert sink.peek(100) == b"3456789abc"
    sink.drop(4)
    assert sink.peek(3) == b"789"


def test_runner_calls_every_step_and_switches_off_a_failing_transport():
    _xport, _ = _fresh()
    a, b = Fake("a"), Fake("b")
    b.fail = RuntimeError("broken")
    r = _xport.Runner([a, b])
    for _ in range(_xport.MAX_STEP_ERRORS + 2):
        r.step_all()
    assert a.steps == _xport.MAX_STEP_ERRORS + 2 and b.steps == _xport.MAX_STEP_ERRORS
    assert r.transports == [a]


def test_runner_thread_runs_and_stops():
    _xport, _ = _fresh()
    a = Fake("a")
    r = _xport.Runner([a])
    r.start()
    assert support.wait_for(lambda: a.steps > 3)
    r.stop()
    n = a.steps
    support.wait_for(lambda: False, 30)
    assert a.steps <= n + 1


def test_a_second_register_of_the_same_name_replaces_the_first():
    _xport, _ = _fresh()
    _xport.register("x", lambda c, r: 1)
    _xport.register("x", lambda c, r: 2)
    assert [n for n, _f in _xport._registry] == ["x"] and _xport._registry[0][1](None, None) == 2


def _tee_calls(_console, refuse=(), occupied=None):
    """Replaces os.dupterm of the console tee: records (stream, slot), refuses the slots in `refuse` with the
    ESP32-S2 ValueError and returns `occupied` as the previous stream of slot 0."""
    calls = []

    def fake(stream, slot=0):
        calls.append((stream, slot))
        if slot in refuse:
            raise ValueError("invalid dupterm index")
        return occupied if slot == 0 else None

    _console._dupterm = fake
    return calls


def test_console_tee_uses_slot_1_when_accepted():
    _, _console = _fresh()
    calls = _tee_calls(_console)
    _console.add_sink(_console.Sink())
    _console.add_sink(_console.Sink())                    # installed only once
    assert [slot for _, slot in calls] == [1]


def test_console_tee_falls_back_to_a_free_slot_0_on_the_esp32_s2():
    _, _console = _fresh()
    calls = _tee_calls(_console, refuse=(1, 2))
    sink = _console.Sink()
    _console.add_sink(sink)
    assert [slot for _, slot in calls] == [1, 0]
    calls[1][0].write(b"hi")                              # the tee on slot 0 feeds the sink
    assert sink.peek(10) == b"hi"


def test_console_tee_leaves_an_occupied_slot_0_alone():
    _, _console = _fresh()
    old = object()
    calls = _tee_calls(_console, refuse=(1,), occupied=old)
    _console.add_sink(_console.Sink())
    assert [slot for _, slot in calls] == [1, 0, 0]
    assert calls[2] == (old, 0)                           # the previous stream was put back
    _console.add_sink(_console.Sink())                    # not retried
    assert len(calls) == 3


def test_transport_starts_even_when_the_console_tee_cannot_be_installed():
    _xport, _console = _fresh()
    _tee_calls(_console, refuse=(0, 1))                   # no slot at all (a TypeError would behave the same)
    root = tmp_root()
    t = Fake("ble")
    _xport.register("ble", lambda cfg, r: t)
    _config(root, "ble")
    started = _xport.start_all(root, threaded=False)
    assert started == [t] and t.started is not None


def test_transport_starts_when_the_dupterm_call_fails_unexpectedly():
    _xport, _console = _fresh()
    _console._dupterm = lambda stream, slot=0: (_ for _ in ()).throw(OSError("boom"))
    root = tmp_root()
    t = Fake("ble")
    _xport.register("ble", lambda cfg, r: t)
    _config(root, "ble")
    assert _xport.start_all(root, threaded=False) == [t]


# ---- the service thread must be gone before the REPL (soft reboot safety) ----

def test_runner_stop_waits_until_the_thread_left_its_loop():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner._alive = True                                  # as if the thread were still inside loop()
    waited = []

    def fake_sleep(ms):
        waited.append(ms)
        if len(waited) == 3:
            runner._alive = False                         # the thread ends after three polls
    _xport._sleep_ms = fake_sleep
    runner.running = True
    runner.stop()
    assert runner.running is False and len(waited) == 3


def test_runner_stop_gives_up_after_the_limit():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner._alive = True                                  # never ends (a step blocked in a driver)
    _xport._sleep_ms = lambda ms: None
    runner.stop(wait_ms=50)                               # returns instead of hanging the REPL
    assert runner.running is False


def test_runner_loop_clears_the_alive_flag_when_it_ends():
    _xport, _ = _fresh()
    t = Fake("ble")
    runner = _xport.Runner([t])
    _xport._sleep_ms = lambda ms: setattr(runner, "running", False)   # one round, then stop
    runner.running = True
    runner.loop()
    assert t.steps == 1 and runner._alive is False


def test_runner_loop_clears_running_when_it_ends_by_itself():
    _xport, _ = _fresh()
    runner = _xport.Runner([])                            # no transport: the loop ends at once
    runner.running = True
    runner.loop()
    assert runner.running is False and runner._alive is False


def test_stop_runner_survives_ctrl_c_while_waiting_and_forgets_the_runner():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner._alive = True                                  # a step that never returns
    _xport._runner = runner
    calls = []

    def ctrl_c(ms):
        calls.append(ms)
        raise KeyboardInterrupt
    _xport._sleep_ms = ctrl_c
    _xport.stop_runner()                                  # must not raise
    assert runner.running is False and _xport._runner is None and calls


def test_park_waits_while_the_runner_runs_and_stops_it_afterwards():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner.running = True
    _xport._runner = runner
    rounds = []

    def fake_sleep(ms):
        rounds.append(ms)
        if len(rounds) == 4:
            runner.running = False                        # e.g. every transport switched itself off
    _xport._sleep_ms = fake_sleep
    _xport.park()
    assert len(rounds) == 4 and _xport._runner is None


def test_park_ends_on_ctrl_c_and_stops_the_runner():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner.running = True
    _xport._runner = runner

    def ctrl_c(ms):
        raise KeyboardInterrupt
    _xport._sleep_ms = ctrl_c
    _xport.park()                                         # the KeyboardInterrupt is swallowed: the REPL follows
    assert runner.running is False and _xport._runner is None


def test_park_stops_at_once_when_ctrl_c_was_already_seen():
    _xport, _ = _fresh()
    runner = _xport.Runner([])
    runner.running = True
    _xport._runner = runner
    _xport._sleep_ms = lambda ms: (_ for _ in ()).throw(AssertionError("must not wait"))
    _xport.park(interrupted=True)
    assert runner.running is False and _xport._runner is None


def test_park_without_a_runner_returns_at_once():
    _xport, _ = _fresh()
    _xport._runner = None
    _xport._sleep_ms = lambda ms: (_ for _ in ()).throw(AssertionError("must not wait"))
    _xport.park()


def test_failing_wifi_service_names_bluetooth_as_the_likely_reason():
    _xport, _ = _fresh()
    ble = tmp_root() + "/ble.json"
    assert _xport._hint("mqtt", ble) is None                   # no ble.json: no hint
    with open(ble, "w") as f:
        f.write("{}")
    assert _xport._hint("espnow", ble) is None                 # only the WiFi service gets the hint
    assert "Bluetooth upload" in _xport._hint("mqtt", ble)


class FakeThreadModule:
    """A _thread whose start_new_thread fails for the given stack sizes (0 = the default size)."""

    def __init__(self, fail_sizes):
        self.size = 0
        self.fail_sizes = fail_sizes
        self.calls = []

    def stack_size(self, n=None):
        old = self.size
        if n is not None:
            self.size = n
        return old

    def start_new_thread(self, fn, args):
        self.calls.append(self.size)
        if self.size in self.fail_sizes:
            raise OSError(12)

    def allocate_lock(self):
        import threading
        return threading.Lock()


def _with_fake_thread(fake, fn):
    import sys
    saved = sys.modules.get("_thread")
    sys.modules["_thread"] = fake
    try:
        return fn()
    finally:
        if saved is None:
            del sys.modules["_thread"]
        else:
            sys.modules["_thread"] = saved


def test_service_thread_that_cannot_start_leaves_a_clean_state_and_park_returns():
    _xport, _ = _fresh()
    fake = FakeThreadModule((_xport.SERVICE_STACK, 0))
    raised = []

    def go():
        try:
            _xport.start_runner([Fake("mqtt")])
        except Exception as e:
            raised.append(str(e))
    _with_fake_thread(fake, go)
    assert raised and "WiFi upload" in raised[0]          # a clear reason, not a silent half state
    assert _xport._runner is None                         # nothing to wait for: park() cannot loop forever
    _xport.park()                                         # returns at once
    assert fake.calls == [_xport.SERVICE_STACK]           # the 8 KB default is not tried for WiFi (known not to work)
    r = _xport.Runner([Fake("mqtt")])
    try:
        _with_fake_thread(fake, r.start)
    except Exception:
        pass
    assert r.running is False and r._alive is False       # the Runner itself is clean as well


def test_service_thread_falls_back_to_the_default_stack_for_bluetooth_and_radio():
    _xport, _ = _fresh()
    fake = FakeThreadModule((_xport.SERVICE_STACK,))
    r = _with_fake_thread(fake, lambda: _xport.start_runner([Fake("ble")]))
    assert fake.calls == [_xport.SERVICE_STACK, 0]        # first the big stack, then the default that is known to work for them
    assert r.running is True
    r.running = False
    _xport._runner = None


# ---- a reset requested by FINISH is never lost, never stale, never postponed (task 232 review) ----
def _pending_reset_rig(delay_left=300):
    """A Runner that counts as running (no thread), a frozen clock and a recording sleep; FINISH has just asked for a reset."""
    import fake_machine
    _xport, _ = _fresh()
    runner = _xport.Runner([Fake("a")])
    runner.running = True
    _xport._runner = runner
    _xport.ticks_ms = lambda: 5000
    slept = []
    _xport._sleep_ms = slept.append
    assert _xport.request_reset(delay_left) is True
    return _xport, runner, slept, fake_machine


def test_a_second_request_does_not_postpone_the_reset():
    _xport, runner, slept, machine = _pending_reset_rig()
    due = _xport._reset_at
    _xport.ticks_ms = lambda: 5200
    assert _xport.request_reset() is True and _xport._reset_at == due


def test_stop_between_request_and_due_time_still_resets_the_board():
    _xport, runner, slept, machine = _pending_reset_rig()
    runner.stop()                                         # Stop over USB / park interrupted: the thread is not alive here
    assert machine._resets == [1] and sum(slept) <= _xport.RESET_DELAY_MS and _xport._reset_at is None


def test_park_interrupted_still_resets_the_board():
    _xport, runner, slept, machine = _pending_reset_rig()
    _xport.park(interrupted=True)
    assert machine._resets == [1] and _xport._runner is None


def test_ctrl_c_while_the_reset_waits_does_not_lose_it():
    _xport, runner, slept, machine = _pending_reset_rig()

    def ctrl_c(ms):
        raise KeyboardInterrupt
    _xport._sleep_ms = ctrl_c
    runner.stop()
    assert machine._resets == [1]


def test_last_transport_switched_off_within_the_delay_still_resets_the_board():
    _xport, runner, slept, machine = _pending_reset_rig()
    runner.transports[0].fail = RuntimeError("radio broke")
    runner.loop()                                         # steps until the transport is switched off, then the loop ends
    assert runner.transports == [] and machine._resets == [1] and runner.running is False and runner._alive is False


def test_the_reset_is_done_once_when_the_thread_and_stop_both_get_to_it():
    _xport, runner, slept, machine = _pending_reset_rig()
    runner.running = False
    runner.loop()                                         # the thread leaves its loop and honours the request
    runner.stop()
    assert machine._resets == [1]


def test_a_stale_request_never_resets_a_new_runner():
    import fake_machine
    _xport, _ = _fresh()
    _xport._reset_at = 1                                  # left over from a runner of an earlier session
    t = Fake("a")
    r = _xport.start_runner([t])
    assert _xport._reset_at is None
    assert support.wait_for(lambda: t.steps > 3)
    _xport.stop_runner()
    assert fake_machine._resets == []


def test_without_a_request_nothing_resets():
    import fake_machine
    _xport, _ = _fresh()
    r = _xport.Runner([Fake("a")])
    r.running = True
    _xport._runner = r
    r.step_all()
    r.stop()
    assert fake_machine._resets == []
