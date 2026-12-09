import numpy as np
import pytest

import calib_baseline_test as bt
import calib_eval as ce
import calib_map_test as mt
import calib_sort_test as st
import self_calibrated as sc

T = np.arange(600) / 30.0          # 20 s at 30 Hz, seconds


def signals(excursions=()):
    """Four noisy signals around 0; each excursion = (first frame, last frame, signal index, size)."""
    rng = np.random.default_rng(0)
    v = rng.normal(0, 1, (4, len(T)))
    for a, b, i, size in excursions:
        v[i, a:b + 1] += size
    return {f"s{i}": v[i] for i in range(4)}


def test_frames_far_from_the_median_are_flagged():
    sigs = signals([(100, 129, 2, 12)])
    z, centre, spread = bt.normal_z(sigs)
    assert spread == pytest.approx(np.ones(4), abs=0.15)
    away = bt.away_frames(z, np.ones(len(T), bool), 3.0)
    assert away[100:130].all() and away[:100].mean() < 0.02
    assert not bt.away_frames(z, np.zeros(len(T), bool), 3.0).any()       # no face: never away


def test_run_rule_keeps_only_long_looks():
    sigs = signals([(60, 89, 0, 12), (300, 359, 1, -12)])                 # 1.0 s and 2.0 s
    found = np.ones(len(T), bool)
    looks = sc.detect(T, sigs, found, 3.0)
    assert len(looks) == 1 and looks[0]["direction"] == "s1-"
    inside = bt.run_frames(T, looks)
    assert inside[300:360].all() and not inside[60:90].any()
    away = bt.away_frames(bt.normal_z(sigs)[0], found, 3.0)
    assert away[60:90].all()                                              # frame level still flags the short one
    bt.check_against_detect(T, away, looks)
    with pytest.raises(ce.EvalError):
        bt.check_against_detect(T, away, [])


def test_delay_is_applied_to_the_scored_frames():
    t = np.arange(10000, 12001, 100.0)
    src = {"t": t, "face": np.ones(21, bool), "sig": np.zeros((21, 4))}
    windows = [{"proto": "R", "key": 1, "stage": "grid", "t0": 10500, "t1": 12000, "closed": True, "reason": ""}]
    matrix = np.column_stack([np.arange(21) >= 10, np.zeros(21), np.zeros((21, 4))])      # flagged from 11000 on
    for d, n, flagged in ((0, 16, 11 / 16), (1.0, 11, 1.0), (1.5, 6, 1.0)):
        frames = st.reference_frames(src, matrix, mt.delayed(windows, d))[0]
        got = bt.cells(frames, 0)["dots"]
        assert got[0] == n and got[1] == pytest.approx(100 * flagged) and got[2] == pytest.approx(100 - 100 * flagged)


def test_counting_rule():
    full = {look: 80.0 for look in st.LOOKS}
    weak = {**full, "above": 60.0}
    by_run = {"a": {"x": full}, "b": {"x": weak}, "c": {"x": {**full, "phone": 10.0}}}
    assert bt.count_rule(by_run, 50) == 2 and bt.count_rule(by_run, 70) == 1
    assert bt.best_of({"x": {**full, "above": 0.0}, "y": full}) == "y"


def test_direction_shares():
    m = np.zeros((4, 6))
    m[:, 2] = [5, 5, -5, 0]
    got = {(r["signal"], r["sign"]): r["pct_frames"] for r in bt.direction({"dots": (m, None)}, 3.0, ("a", "b", "c", "d"))}
    assert got[("a", "+")] == 50 and got[("a", "-")] == 25 and got[("b", "+")] == 0
