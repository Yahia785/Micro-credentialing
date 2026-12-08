import numpy as np
import pytest

import calib_map_test as mt
import calib_retest as rt


def run(offset_y=0.0, wobble=1.0):
    """Signals are the screen position itself (head twice), optionally shifted up/down."""
    points = np.tile(mt.TARGETS, 2) + [0, offset_y, 0, offset_y]
    return {"points": points, "wobble": np.full(4, wobble), "fit": mt.fit(points, mt.TARGETS, "M1r"),
            "frames": [np.tile(p, (5, 1)) for p in points]}


def test_identical_runs_do_not_move():
    shift, _ = rt.point_shift(run(), run())
    assert np.all(shift == 0)
    assert rt.model_shift(run(), run(), 0.5625) == pytest.approx(np.zeros((9, 3)))


def test_point_shift_uses_the_mean_wobble():
    shift, wobble = rt.point_shift(run(wobble=0.01), run(offset_y=0.1, wobble=0.03))
    assert wobble == pytest.approx(np.full(4, 0.02))
    assert shift == pytest.approx(np.tile([0, 5, 0, 5], (9, 1)))


def test_model_shift_is_the_offset_in_screen_units():
    got = rt.model_shift(run(), run(offset_y=0.1), 0.5)
    assert got[:, 0] == pytest.approx(np.zeros(9), abs=0.001)
    assert got[:, 1] == pytest.approx(np.full(9, 0.1), abs=0.001)
    assert got[:, 2] == pytest.approx(np.full(9, 0.05), abs=0.001)
