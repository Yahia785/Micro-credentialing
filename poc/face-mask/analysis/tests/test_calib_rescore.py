import numpy as np
import pytest

import calib_rescore as rs

LOOKS = ("dots", "keyboard", "second screen", "phone", "above")


def estimates(**overrides):
    """Everything on screen unless a look is given other points."""
    base = {look: np.full((10, 2), 0.5) for look in LOOKS}
    base.update(overrides)
    return base


def test_off_screen_on_any_side_counts_as_away():
    sides = np.array([[0.5, -0.2], [0.5, 1.2], [-0.2, 0.5], [1.2, 0.5], [1.3, 1.3], [0.5, 0.5]])
    away = rs.m1r_away(estimates(phone=sides), 0.0)
    assert away["phone"] == (6, pytest.approx(100 * 5 / 6))
    assert away["dots"] == (10, 0)


def test_margin_widens_the_screen():
    pts = np.array([[0.5, 1.08], [1.12, 0.5], [0.5, 1.29]])
    assert rs.m1r_away(estimates(above=pts), 0.0)["above"][1] == 100
    assert rs.m1r_away(estimates(above=pts), 0.10)["above"][1] == pytest.approx(100 * 2 / 3)
    assert rs.m1r_away(estimates(above=pts), 0.30)["above"][1] == 0


def row(**kw):
    away = {"dots": (10, 10.0), "keyboard": (10, 0.0), "second screen": (10, 100.0), "phone": (10, 100.0), "above": (10, 100.0)}
    away.update({k: (10, v) for k, v in kw.items()})
    return rs.row_from("rec", "masked", "baseline", "k=3", away)


def test_keyboard_is_reported_but_not_part_of_the_rule():
    r = row(keyboard=0.0)
    assert r["keyboard_away"] == 0 and r["dots_screen"] == 90
    assert rs.works(r, 70) and rs.works(r, 50)
    assert rs.works(row(keyboard=100.0), 70)
    assert not rs.works(row(phone=60.0), 70) and rs.works(row(phone=60.0), 50)
    assert not rs.works(row(dots=40.0), 70)               # dots called screen = 60


def test_counting_runs_and_the_fixed_setting():
    def make(rec, setting, **kw):
        return {**row(**kw), "recording": rec, "setting": setting}

    rows = [make("a", "k=3"), make("a", "k=2", phone=0.0), make("b", "k=2"), make("b", "k=3", phone=0.0),
            make("c", "k=2", phone=0.0), make("c", "k=3", phone=0.0)]
    assert rs.count_runs(rows, 70) == 2
    assert rs.count_runs(rows, 70, "k=3") == 1
    assert rs.count_runs(rows, 50, "k=2") == 1


def test_decision():
    def counts(formula, base):
        return [{"source": "masked", "method": "M1r B", "any_setting_70": formula},
                {"source": "masked", "method": "baseline", "any_setting_70": base}]

    assert rs.decision(counts(2, 1)) == "formula"
    assert rs.decision(counts(1, 1)) == "baseline"
    assert rs.decision(counts(0, 2)) == "baseline"
