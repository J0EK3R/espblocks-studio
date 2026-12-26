# _trace.py - optional hardware trace used by the conformance tests.
#
# On the board `sink` stays None and rec() costs one comparison. The tests set
# `sink = []` and then compare the recorded entries with the traces of the simulator
# (see sim/state.ts: the entry kinds and arguments are identical).

sink = None


def rec(*entry):
    """Records one trace entry [kind, args...] when tracing is enabled."""
    if sink is not None:
        sink.append(list(entry))
