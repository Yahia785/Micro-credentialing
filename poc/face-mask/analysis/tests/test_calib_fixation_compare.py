import numpy as np
import pytest

import calib_eval as ce
import calib_fixation_compare as fc

T = np.arange(60) * 33.0


def still(x=0.0, y=0.0, n=60):
    return np.tile([x, y], (n, 1)) + np.random.default_rng(0).uniform(-0.1, 0.1, (n, 2))


def test_idt_clean_fixation():
    assert fc.idt(T, still(), 100, 1) == [(0, 59)]
    assert fc.idt(T, still(), 5000, 1) == []


def test_idt_jump_gives_two_fixations():
    xy = still()
    xy[20:] += 5
    assert fc.idt(T, xy, 100, 1) == [(0, 19), (20, 59)]


def test_idt_short_spike_and_missing_frame_split():
    xy = still()
    xy[30:32] += 5
    assert fc.idt(T, xy, 100, 1) == [(0, 29), (32, 59)]
    xy = still()
    xy[30] = np.nan
    assert fc.idt(T, xy, 100, 1) == [(0, 29), (31, 59)]


def test_dispersion_is_sum_of_both_ranges():
    assert fc.dispersion(np.array([[0, 0], [1.5, 0.5], [0.5, 2]])) == 3.5


def test_longest_fixation_is_cut_to_the_item():
    inside = (T >= T[10]) & (T <= T[40])
    idx = fc.longest_inside(T, [(0, 15), (20, 59)], inside, np.ones(60, bool))
    assert (idx[0], idx[-1]) == (20, 40)
    assert not len(fc.longest_inside(T, [(0, 10)], inside, np.ones(60, bool)))


def test_late_part():
    valid = np.ones(60, bool)
    idx = fc.late_frames(T, valid, T[30], T[0], T[50], "B")
    assert (idx[0], idx[-1]) == (30, 50)
    assert not len(fc.late_frames(T, valid, None, T[0], T[50], "B"))
    assert not len(fc.late_frames(T, valid, T[47], T[0], T[50], "B"))       # 4 frames
    assert fc.late_frames(T, valid, None, T[10], T[20], "A")[0] == 10


def session(scale):
    """R and B see the same values: noise of the given size around each grid point."""
    def cal(t, proto, stage, event, pos=None, target=None):
        return {"type": "cal", "t": t, "proto": proto, "stage": stage, "event": event, "pos": pos, "target": target}

    records, t, sig, now = [], [], [], 0.0
    noise = np.random.default_rng(1).normal(size=(90, 4)) * scale
    for proto in "ABR":
        records.append(cal(now, proto, "segment", "start"))
        for key in (*range(1, 10), "kbd"):
            stage, pos, target = ("grid", key, "dot") if key != "kbd" else ("keyboard", None, "kbd")
            records.append(cal(now, proto, stage, "start", pos, target))
            if proto == "B" and stage == "grid":
                records.append(cal(now + 1000, proto, stage, "first_key", pos, target))
            records.append(cal(now + 2999, proto, stage, "end", pos, target))
            col, row = ((key - 1) % 3, (key - 1) // 3) if key != "kbd" else (1, 3)
            t += [now + i * 100 / 3 for i in range(90)]
            sig += list(np.array([col, row, col, row]) * 20 * scale + noise)
            now += 3000
        records.append(cal(now, proto, "segment", "end"))
        now += 100
    return records, ce.as_source(t, [True] * len(t), [s.tolist() for s in sig])


def test_wobble_units_and_zero_error_when_b_equals_r():
    scale = np.array([0.01, 0.02, 0.5, 1.0])
    records, src = session(scale)
    ref = fc.reference(records, "ABR", src)
    assert ref["wobble"] == pytest.approx(0.67 * scale, rel=0.3)
    double = fc.reference(records, "ABR", {**src, "sig": src["sig"] * 2})
    assert double["wobble"] == pytest.approx(2 * ref["wobble"])
    assert double["points"][5] / double["wobble"] == pytest.approx(ref["points"][5] / ref["wobble"])
    idx = np.flatnonzero((src["t"] >= 500) & (src["t"] <= 2999))
    norm = src["sig"] / ref["wobble"]
    exact = np.median(norm[idx], axis=0)
    row = fc.point_row("late", "B", 1, idx, src["t"], norm, exact)
    assert [row[f"err_{f}"] for f in fc.FIELDS] == [0, 0, 0, 0]
    summary = fc.summarise([row])
    late_b = next(s for s in summary if s["setting"] == "late" and s["proto"] == "B")
    assert late_b["usable"] == 1 and all(late_b[f"acc_max_{f}"] == 0 for f in fc.FIELDS)


def test_i2mc_conversion_and_run():
    opts = fc.i2mc_parameters(40, 20, 1536)
    assert opts["maxMergeDist"] == pytest.approx(30 * 40 / 1536) and opts["xres"] == 40
    t = np.arange(200) * 100 / 3
    xy = np.random.default_rng(0).normal(0, 0.5, (200, 2))
    xy[100:] += 20
    fix = fc.i2mc(t, xy, opts)
    assert any(b < 105 for _, b in fix) and any(a > 95 for a, _ in fix)
    assert not any(a < 95 and b > 105 for a, b in fix)
