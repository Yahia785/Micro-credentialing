import numpy as np
import pytest

import calib_sort_test as st


def grid(dx=10.0, dy=6.0):
    """9 screen points and a keyboard point below; the head signals are twice the eye signals."""
    pts = [((p - 1) % 3 * dx, (p - 1) // 3 * dy) for p in range(1, 10)] + [(dx, 5 * dy)]
    return np.array([[x, y, 2 * x, 2 * y] for x, y in pts], float)


def test_nearest_point_and_radius_cut():
    frames = np.array([[1, 0, 2, 0], [10, 6, 20, 12], [10, 29, 20, 58], [100, 0, 200, 0]], float)
    d = st.distances(frames, grid(), st.DISTANCES["eyes"])
    label, nearest = st.sort_frames(d, 1.0)
    assert list(nearest[:3]) == [0, 4, 9]
    assert list(label) == ["screen", "screen", "keyboard", "off"]     # exactly on the radius counts as inside
    assert list(st.sort_frames(d, 0.5)[0]) == ["off", "screen", "off", "off"]


def test_missing_point_is_never_nearest():
    pts = grid()
    pts[0] = np.nan
    assert st.sort_frames(st.distances(np.zeros((1, 4)), pts, (0, 1)), 99)[1][0] != 0


def test_r_min_from_a_3x3_grid():
    # 6 horizontal neighbours 10 apart, 6 vertical 6 apart: median 8
    assert st.r_min(grid(), (0, 1)) == pytest.approx(4)
    assert st.r_min(grid(), (2, 3)) == pytest.approx(8)
    assert st.r_min(grid(), (0, 1, 2, 3)) == pytest.approx(4 * np.sqrt(5))


def test_percentages_by_hand():
    frames = np.array([[0, 0, 0, 0], [10, 0, 20, 0], [11, 0, 22, 0], [10, 30, 20, 60], [60, 0, 120, 0]], float)
    d = st.distances(frames, grid(), (0, 1))
    got = st.shares(d, 3, np.array([1, 2, 3, 1, 1]))
    assert (got["pct_screen"], got["pct_keyboard"], got["pct_off"]) == (60, 20, 20)
    assert got["pct_correct_position"] == pytest.approx(100 * 2 / 3)


def test_eyes_only_and_head_only():
    frame = np.array([[0, 0, 20, 12]], float)        # eyes on position 1, head on position 5
    for name, nearest, off in (("eyes", 0, 0), ("head", 4, 0)):
        label, got = st.sort_frames(st.distances(frame, grid(), st.DISTANCES[name]), 1)
        assert (got[0], label[0]) == (nearest, "screen")
    assert st.sort_frames(st.distances(frame, grid(), st.DISTANCES["all"]), 1)[0][0] == "off"


def test_accuracy_is_mean_distance_from_reference():
    ref = grid()[:9]
    assert st.accuracy(grid(), ref, (0, 1)) == 0
    assert st.accuracy(grid(), ref + [3, 4, 0, 0], (0, 1)) == pytest.approx(5)
