# test_api.py - API surface: enum values, JS-compatible text/number helpers, Math.
import support


def test_enum_values_match_typescript():
    support.fresh()
    from espbits import api
    assert api.Button.A == 1 and api.Button.B == 2 and api.Button.AB == 3
    assert api.TouchPad.P == 0 and api.TouchPad.N == 5
    assert api.Gesture.SHAKE == 1 and api.Gesture.LOGO_DOWN == 5
    assert api.Note.C == 262 and api.Note.HIGH_C == 523
    assert api.Colors.RED == 0xFF0000 and api.Colors.BLACK == 0


def test_str_is_javascript_like():
    support.fresh()
    from espbits import api
    assert api.str(5.0) == "5"
    assert api.str(5) == "5"
    assert api.str(2.5) == "2.5"
    assert api.str(True) == "true"
    assert api.str("x") == "x"
    assert api.str(1 / 3) == "0.333333333333"


def test_math_matches_javascript():
    support.fresh()
    from espbits import api
    M = api.Math
    assert M.round(2.5) == 3
    assert M.round(-2.5) == -2
    assert M.floor(1.9) == 1
    assert M.constrain(15, 0, 10) == 10
    assert M.map(5, 0, 10, 0, 100) == 50
    assert M.idiv(-7, 2) == -3
    assert M.sign(-3) == -1
    assert 0 <= M.random_range(0, 5) <= 5


def test_use_board_selects_pin_table():
    support.fresh()
    from espbits import api, _board
    api.use_board("iotbit")
    assert _board.cfg().LED_PIN == 17
    assert _board.cfg().EDGE[5] == 0
    assert 12 not in _board.cfg().EDGE   # P12 is not routed on the iot:bit
