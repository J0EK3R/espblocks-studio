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
