import numpy as np
import pytest

import calib_map_test as mt


def signals_for(targets):
    """Eye and head each carry half of the screen position, in arbitrary units."""
    x, y = targets[:, 0], targets[:, 1]
    return np.stack([0.2 * x - 0.1, 0.05 * y, 30 * x - 15, 20 * y + 3], axis=1)


@pytest.mark.parametrize("model, tolerance", [("M1", 1e-9), ("M1r", 0.01), ("M2r", 0.01), ("M3r", 0.02)])
def test_known_linear_mapping_is_recovered(model, tolerance):
    f = mt.fit(signals_for(mt.TARGETS), mt.TARGETS, model)
    new = np.array([[0.2, 0.7], [0.8, 0.3], [1.2, 1.3]])
    assert mt.estimate(f, signals_for(new))[:2] == pytest.approx(new[:2], abs=tolerance)
    assert f["loto"] == pytest.approx(mt.TARGETS, abs=tolerance)
    assert all(a == 0 for a in f["alpha"]) if model == "M1" else all(a in mt.ALPHAS for a in f["alpha"])


def test_ridge_shrinks_toward_the_mean():
    X, y = np.array([[-1.0], [0.0], [1.0]]), np.array([1.0, 2.0, 3.0])
    assert mt.solve(X, y, 0) == pytest.approx([2, 1])
    assert mt.solve(X, y, 2) == pytest.approx([2, 0.5])


def test_sides_and_corners():
    pts = np.array([[0.5, 0.5], [0.5, -0.2], [0.5, 1.2], [-0.2, 0.5], [1.2, 0.5], [1.3, 1.1], [1.1, 1.3], [-0.1, -0.1]])
    label, corner = mt.sort_points(pts, 0)
    assert list(label) == ["screen", "above", "below", "left", "right", "right", "below", "above"]
    assert list(corner) == [False] * 5 + [True] * 3


def test_margins():
    pts = np.array([[0.5, 1.08], [-0.15, 0.5], [1.0, 1.0]])
    assert list(mt.sort_points(pts, 0.0)[0]) == ["below", "left", "screen"]
    assert list(mt.sort_points(pts, 0.10)[0]) == ["screen", "left", "screen"]
    assert list(mt.sort_points(pts, 0.20)[0]) == ["screen", "screen", "screen"]


def test_cells_and_errors():
    pts = np.array([[0.5, 1.5], [0.5, 0.5], [2.0, 0.5], [0.5, -1.0]])
    assert mt.cell(pts, 0, "keyboard")["pct_correct"] == 25
    assert mt.cell(pts, 0, "second screen")["pct_correct"] == 75
    got = mt.errors(np.array([[0.3, 0.4]]), np.array([[0.0, 0.0]]), 0.5)
    assert got["x_mean"] == pytest.approx(0.3) and got["y_worst"] == pytest.approx(0.4)
    assert got["dist_mean"] == pytest.approx(np.hypot(0.3, 0.2))


def test_delay_moves_only_r_window_starts():
    windows = [{"proto": p, "key": 1, "stage": "grid", "t0": 10500, "t1": 12000, "closed": True, "reason": ""} for p in "AR"]
    assert mt.delayed(windows, 0) == windows
    assert [w["t0"] for w in mt.delayed(windows, 1.0)] == [10500, 11000]      # 1.0 s after the instruction at 10000
    assert [w["t0"] for w in mt.delayed(windows, 1.5)] == [10500, 11500]
    left_out = mt.skipped_start(windows, 1.5)
    assert [(w["t0"], w["t1"], w["closed"]) for w in left_out] == [(10500, 11500, False)]
    src = {"t": np.arange(10000, 12001, 100.0), "face": np.ones(21, bool), "sig": np.zeros((21, 4))}
    assert mt.window_counts(src, mt.delayed(windows, 0)) == {1: 16}
    assert mt.window_counts(src, mt.delayed(windows, 1.5)) == {1: 6}
