import numpy as np
import pytest

import calib_eval as ce


def cal(t, proto, stage, event, pos=None, target=None):
    return {"type": "cal", "t": t, "proto": proto, "stage": stage, "event": event, "pos": pos, "target": target}


def point(key):
    """True signal values (gaze_x, gaze_y, head_x, head_y) while looking at a target."""
    if isinstance(key, int):
        col, row = (key - 1) % 3 - 1, (key - 1) // 3 - 1
        return np.array([0.3 * col, 0.2 * row, 10.0 * col, 8.0 * row])
    return {"kbd": np.array([0.0, 0.6, 0.0, 20.0]), "second_screen": np.array([0.9, 0.0, 30.0, 0.0]),
            "phone_desk": np.array([-0.5, 0.7, -18.0, 25.0]), "above": np.array([0.0, -0.6, 0.0, -22.0])}[key]


def session(order="ABR"):
    """cal records and a 100 fps source in which every method sees exactly the same values."""
    records, frames, t = [], [], 0.0
    rng = np.random.default_rng(0)
    noise = np.array([0.01, 0.01, 0.3, 0.3])
    jitter = rng.normal(size=(300, 4)) * noise
    for proto in order:
        records.append(cal(t, proto, "segment", "start"))
        keys = [*range(1, 10), "kbd", *(ce.OFF_TARGETS if proto == "R" else ())]
        for key in keys:
            stage = "grid" if isinstance(key, int) else "keyboard" if key == "kbd" else "offscreen"
            pos, target = (key, "dot") if stage == "grid" else (None, "kbd" if key == "kbd" else key)
            records.append(cal(t, proto, stage, "start", pos, target))
            if proto == "B" and stage == "grid":
                records.append(cal(t + 1500, proto, stage, "first_key", pos, target))
            records.append(cal(t + 2990, proto, stage, "end", pos, target))
            frames += [(t + 10 * i, point(key) + jitter[i]) for i in range(300)]
            t += 3000
        records.append(cal(t, proto, "segment", "end"))
        t += 100
    src = ce.as_source([f[0] for f in frames], [True] * len(frames), [f[1].tolist() for f in frames])
    return records, src


def window(windows, proto, key):
    return next(w for w in windows if w["proto"] == proto and w["key"] == key)


def test_windows_from_cal_lines_with_restart_and_short_reading_window():
    recs = [cal(0, "A", "segment", "start"),
            cal(100, "A", "grid", "start", 1, "dot"), cal(900, "A", "grid", "restart", 1, "dot"),
            cal(2900, "A", "grid", "end", 1, "dot"), cal(3000, "A", "segment", "end"),
            cal(4000, "B", "segment", "start"),
            cal(4000, "B", "grid", "start", 1, "code"), cal(5200, "B", "grid", "first_key", 1, "code"),
            cal(9000, "B", "grid", "end", 1, "code"),
            cal(9000, "B", "grid", "start", 2, "code"), cal(9400, "B", "grid", "first_key", 2, "code"),
            cal(9900, "B", "grid", "end", 2, "code"),
            cal(10000, "B", "grid", "start", 3, "word"), cal(10500, "B", "grid", "end", 3, "word"),
            cal(10500, "B", "compose", "start"), cal(12000, "B", "compose", "end"),
            cal(12000, "B", "segment", "end")]
    ws = ce.windows_from_records(recs, "ABR")
    a = window(ws, "A", 1)
    assert (a["t0"], a["t1"]) == (1400, 2900) and not a["reason"]            # last attempt only
    b = window(ws, "B", 1)
    assert (b["t0"], b["t1"]) == (4200, 5200) and not b["closed"]            # ends at first_key
    assert list(ce.frame_mask(b, np.array([4199, 4200, 5199, 5200, 8000]))) == [False, True, True, False, False]
    assert window(ws, "B", 2)["reason"] == "reading window too short"
    assert window(ws, "B", 3)["reason"] == "no first_key"
    assert window(ws, "A", 2)["reason"] == "stage missing"
    assert not any(w["stage"] == "compose" for w in ws)
    assert len(ws) == 10 + 10 + 13


def one_window(sig, face=None):
    src = ce.as_source(list(range(len(sig))), [True] * len(sig) if face is None else face, sig.tolist())
    w = {"proto": "A", "key": 1, "stage": "grid", "t0": 0, "t1": len(sig), "closed": True, "reason": ""}
    return ce.window_stats(w, src)


def test_short_look_away_is_dropped():
    sig = np.random.default_rng(1).normal(0, 0.01, (60, 4))
    sig[20:30] += 1.0
    s = one_window(sig)
    assert s["dropped"]["gaze"] >= 10 and s["dropped"]["head"] >= 10
    assert np.all(np.abs(s["median"]) < 0.01)
    assert ce.judge(s, np.full(4, 0.0067)) == ""            # about the MAD of the undisturbed frames


@pytest.mark.parametrize("factor, usable", [(2, True), (4, False)])
def test_spread_relative_to_normal(factor, usable):
    base = np.tile(np.linspace(-0.02, 0.02, 41)[:, None], (1, 4))
    normal = one_window(base)["mad"]
    reason = ce.judge(one_window(base * factor), normal)
    assert (reason == "") is usable
    one_axis = base.copy()
    one_axis[:, 3] *= factor
    assert (ce.judge(one_window(one_axis), normal) == "") is usable


def test_reference_dots_are_judged_by_the_same_rule():
    records, src = session()
    windows = ce.windows_from_records(records, "ABR")
    inside = ce.frame_mask(window(windows, "R", 5), src["t"])
    src["sig"][inside] = point(5) + (src["sig"][inside] - point(5)) * 5
    res = ce.evaluate(windows, src)
    assert res["unusable"]["R"] == [5] and "x normal" in res["stats"][("R", 5)]["reason"]
    assert res["stats"][("R", 5)]["ratio"] == pytest.approx(np.full(4, 5), rel=0.2)
    assert res["unusable"]["A"] == []


def test_scattered_window_and_too_few_frames_are_unusable():
    s = one_window(np.random.default_rng(2).uniform(-1, 1, (60, 4)))
    assert "x normal" in ce.judge(s, np.full(4, 0.01))
    few = one_window(np.zeros((60, 4)), face=[i < 4 for i in range(60)])
    assert "fewer than 5" in ce.judge(few, np.full(4, 0.01))


def test_normalisation_by_reference_span():
    records, src = session()
    res = ce.evaluate(ce.windows_from_records(records, "ABR"), src)
    assert res["span"] == pytest.approx([0.6, 0.4, 20, 16], rel=0.05)
    m = {"median": np.array([0.36, 0.1, 5.0, 4.0])}
    r = {"median": np.array([0.3, 0.0, 0.0, 0.0])}
    e = ce.position_error(m, r, np.array([0.6, 0.4, -10.0, 16.0]))
    assert e["gaze_x"] == pytest.approx(0.1) and e["gaze_y"] == pytest.approx(0.25)
    assert e["head_x"] == pytest.approx(-0.5)
    assert e["gaze"] == pytest.approx(np.hypot(0.1, 0.25)) and e["head"] == pytest.approx(np.hypot(0.5, 0.25))


def test_identical_methods_give_zero_error_and_good_labels():
    records, src = session("BAR")
    res = ce.evaluate(ce.windows_from_records(records, "BAR"), src)
    assert all(e["usable"] for e in res["errors"])
    assert res["summary"]["A"]["gaze"]["max"] == pytest.approx(0, abs=1e-9)
    assert res["summary"]["A"]["head"]["kbd"] == pytest.approx(0, abs=1e-9)
    assert res["summary"]["B"]["gaze"]["max"] < 0.05
    assert all(res["summary"]["A"][n]["max"] == pytest.approx(0, abs=1e-9) for n in ce.SIGNALS)
    share = res["shares"][("A", 0.2)]
    assert share["screen"] > 0.99 and share["off"] > 0.99 and share["keyboard"] > 0.7
    kbd = next(r for r in res["labels"] if r["method"] == "A" and r["margin"] == 0.2 and r["key"] == "kbd")
    assert kbd["majority"] == "keyboard"


@pytest.mark.parametrize("bad, failed", [(2, False), (3, True)])
def test_three_of_nine_unusable_fails_the_calibration(bad, failed):
    records, src = session()
    windows = ce.windows_from_records(records, "ABR")
    for p in range(1, bad + 1):
        window(windows, "A", p)["reason"] = "reading window too short"
    res = ce.evaluate(windows, src)
    assert res["failed"]["A"] is failed and not res["failed"]["B"]
    assert res["summary"]["A"]["n_positions"] == 9 - bad
    assert len([e for e in res["errors"] if e["method"] == "A"]) == 10          # numbers are still reported


def test_hull_growth_and_labels():
    square = ce.convex_hull(np.array([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]], float))
    assert len(square) == 4
    pts = np.array([[0.5, 0.5], [1.15, 0.5], [1.15, 1.15], [-0.25, 0.5]])
    assert list(ce.in_grown_hull(pts, square, 0.0)) == [True, False, False, False]
    assert list(ce.in_grown_hull(pts, square, 0.2)) == [True, True, False, False]
    assert list(ce.in_grown_hull(pts, square, 0.3)) == [True, True, True, True]
    assert not ce.in_grown_hull(pts, ce.convex_hull(np.empty((0, 2))), 0.5).any()
    hulls = {"gaze": square, "head": square}
    kbd = {"median": np.array([0.5, 2.0, 0.5, 2.0]), "mad": np.full(4, 0.1)}
    sig = np.array([[0.5, 0.5, 0.5, 0.5], [0.5, 2.2, 0.5, 1.8], [0.5, 0.5, 3.0, 0.5], [0.5, 2.5, 0.5, 2.0]])
    assert list(ce.label_frames(sig, hulls, kbd, np.ones(4), 0.0)) == ["screen", "keyboard", "off", "off"]


def test_only_abr_or_bar(tmp_path):
    (tmp_path / "sidecar-x.jsonl").write_text('{"type":"header","mode":"calibration-lab","order":"A","protocolVersion":2}\n')
    with pytest.raises(ce.EvalError, match="ABR or BAR"):
        ce.find_recording(tmp_path)
