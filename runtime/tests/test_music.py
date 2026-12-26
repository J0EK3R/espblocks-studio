# test_music.py - buzzer: PWM frequency/duty, durations, melody table, tempo.
import support


def _setup():
    support.fresh()
    import machine
    from espbits import music, api
    return machine, music, api


def test_play_tone_drives_pwm_and_silences():
    machine, music, api = _setup()
    music.play_tone(api.Note.A, 30)
    pwm = machine.PWM.instances[0]
    assert pwm.pin.num == 16
    assert (440, 32768) in pwm.history     # sounding at 440 Hz, 50 % duty
    assert pwm.duty == 0                   # silent afterwards


def test_ring_tone_keeps_sounding_until_stop():
    machine, music, api = _setup()
    music.ring_tone(1000)
    assert machine.PWM.instances[0].duty == 32768
    music.stop_all_sounds()
    assert machine.PWM.instances[0].duty == 0


def test_melody_durations_follow_tempo():
    machine, music, api = _setup()
    music.set_tempo(600)                   # 100 ms per beat keeps the test fast
    assert music.tempo() == 600
    music.play_melody(api.Melodies.POWER_UP)
    tones = [e for e in support.trace() if e[0] == "tone"]
    assert tones == [["tone", 392, 25], ["tone", 494, 25], ["tone", 587, 50]]
