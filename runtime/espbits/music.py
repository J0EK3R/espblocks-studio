# music.py - tones on the passive buzzer (PWM).

import machine
from espbits import _board, _sched, _trace

_pwm = None
_tempo = 120

# Same table as sim/api.ts: [frequency Hz, beats (quarter notes x4)] per note
MELODIES = (
    ((262, 1), (262, 1), (262, 1), (208, 4)),
    ((330, 1), (330, 1), (349, 1), (392, 1)),
    ((392, 1), (494, 1), (587, 2)),
    ((587, 1), (494, 1), (392, 2)),
)


def _ensure():
    """Creates the PWM output on first use."""
    global _pwm
    if _pwm is None:
        with _sched.init_lock:
            if _pwm is None:
                _sched.add_cleanup(_silence)
                _pwm = machine.PWM(machine.Pin(_board.cfg().BUZZER_PIN), freq=1000, duty_u16=0)
    return _pwm


def _silence():
    """Switches the buzzer off."""
    if _pwm is not None:
        _pwm.duty_u16(0)


def _start(freq):
    """Starts a tone (freq 0 = silence)."""
    pwm = _ensure()
    if freq > 0:
        pwm.freq(int(freq))
        pwm.duty_u16(32768)
    else:
        pwm.duty_u16(0)


def play_tone(frequency, ms):
    """Plays a tone and waits until it is finished."""
    _trace.rec("tone", frequency, ms)
    _start(frequency)
    try:
        _sched.pause(ms)
    finally:
        _silence()


def ring_tone(frequency):
    """Starts a tone that continues until stopped."""
    _trace.rec("ring", frequency)
    _start(frequency)


def rest(ms):
    """Silence for ms milliseconds."""
    _trace.rec("rest", ms)
    _start(0)
    _sched.pause(ms)


def stop_all_sounds():
    """Stops the buzzer."""
    _trace.rec("stop")
    _start(0)


def play_melody(melody):
    """Plays one of the built-in melodies and waits."""
    beat_ms = 60000 / _tempo
    for freq, beats in MELODIES[melody]:
        play_tone(freq, int(beat_ms * beats / 4 + 0.5))


def set_tempo(bpm):
    """Sets the tempo in beats per minute."""
    global _tempo
    _tempo = bpm


def tempo():
    """Returns the tempo."""
    return _tempo
