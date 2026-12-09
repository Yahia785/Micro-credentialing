import numpy as np
import pytest

import calib_box_test as bx

POINTS = np.array([[x, 10 * y, 2 * x, 0.5 * y] for y in range(3) for x in range(3)], float)   # ranges 2, 20, 4, 1


def test_box_is_the_range_of_the_nine_points():
    lo, hi = bx.box(POINTS, 0)
    assert list(lo) == [0, 0, 0, 0] and list(hi) == [2, 20, 4, 1]


def test_margin_widens_each_side_by_its_own_range():
    lo, hi = bx.box(POINTS, 0.1)
    assert lo == pytest.approx([-0.2, -2, -0.4, -0.1]) and hi == pytest.approx([2.2, 22, 4.4, 1.1])


def test_inside_and_outside():
    lo, hi = bx.box(POINTS, 0)
    frames = np.array([[1, 10, 2, 0.5], [0, 0, 0, 0], [2, 20, 4, 1], [3, 10, 2, 0.5], [1, 10, 2, 1.2], [1, -1, 2, 0.5]])
    assert list(bx.away_frames(frames, lo, hi)) == [False, False, False, True, True, True]
    lo, hi = bx.box(POINTS, 0.1)
    assert list(bx.away_frames(frames, lo, hi)) == [False, False, False, True, True, False]


def test_each_signal_alone_makes_a_frame_away():
    lo, hi = bx.box(POINTS, 0.05)
    centre = (lo + hi) / 2
    for i in range(4):
        for sign in (-1, 1):
            frame = centre.copy()
            frame[i] = (lo if sign < 0 else hi)[i] + sign * 1e-3
            assert bx.away_frames(frame[None], lo, hi)[0]


def test_away_percentages_per_look_and_counting():
    frames = {"dots": (np.array([[1, 10, 2, 0.5]] * 3 + [[9, 9, 9, 9]]), None), "keyboard": (np.empty((0, 4)), None)}
    got = bx.box_away(frames, POINTS, 0.0)
    assert got["dots"] == (4, 25.0) and got["keyboard"][0] == 0

    def row(rec, method, ok):
        away = {"dots": (4, 0.0), "keyboard": (4, 0.0), "second screen": (4, 100.0 if ok else 0.0), "phone": (4, 100.0), "above": (4, 100.0)}
        return {**bx.rs.row_from(rec, "masked", method, "margin 0.15", away)}

    box_rows = [row("a", "box A", True), row("b", "box A", False), row("a", "box B", False)]
    m1r_rows = [row("a", "M1r A", True), row("b", "M1r A", True), row("a", "M1r B", False)]
    res = {r["calibration"]: r for r in bx.counts(box_rows, m1r_rows, ("a", "b"))}
    assert (res["A"]["box_any"], res["A"]["M1r_any"], res["A"]["formula_adds"]) == (1, 2, True)
    assert (res["B"]["box_any"], res["B"]["M1r_any"], res["B"]["formula_adds"]) == (0, 0, False)
