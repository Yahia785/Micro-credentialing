import math
from types import SimpleNamespace

import numpy as np
import pytest

import check_mask_clamp as cm
import raw_geometry as rg

W, H = 640, 480
# Expected values were produced by running client/src/mask.ts drawFaceMask on the same landmarks.
# name: (width, lid, iris dx, iris dy, iris radius, roll deg), rx, ry, iris radius drawn, image-left pupil centre
CASES = {
    "centred": ((40, 16, 0, 0, 7, 0), 24.8, 12, 7, (260, 200)),
    "down_free": ((40, 18, 1, 1.5, 6, 0), 24.8, 13.5, 6, (261, 201.5)),
    "down_clamped": ((40, 14, 0, 6, 7, 0), 24.8, 10.5, 7, (260, 203.5)),
    "diagonal_clamped": ((40, 16, 14, 4, 7, 0), 24.8, 12, 7, (272.47908262854014, 203.5654521795829)),
    "lids_closed": ((40, 3, 2, 4, 7, 0), 24.8, 9, 7, (260.99842564214845, 201.99685128429692)),
    "reset_flat": ((40, 8, 3, 5, 10, 0), 24.8, 9, 10, (260, 200)),
    "small_iris": ((40, 16, 5, 2, 2, 0), 24.8, 12, 4.8, (265, 202)),
    "rotated": ((50, 15, -4, 7, 8, 20), 31, 11.25, 8, (257.15255840422617, 202.41097397412815)),
    "reset_huge_iris": ((40, 16, 3, 3, 30, 0), 24.8, 12, 30, (260, 200)),
}
FLAGS = {"down_clamped": "clamped", "diagonal_clamped": "clamped", "lids_closed": "clamped", "rotated": "clamped",
         "reset_flat": "reset", "reset_huge_iris": "reset"}


def landmarks(width, lid, dx, dy, r, roll):
    c, s = math.cos(math.radians(roll)), math.sin(math.radians(roll))
    lm = [SimpleNamespace(x=0.5, y=0.5) for _ in range(478)]
    e = rg.EYES[0]

    def put(i, a, b):
        lm[i] = SimpleNamespace(x=(260 + a * c - b * s) / W, y=(200 + a * s + b * c) / H)

    put(e["img_left"], -width / 2, 0), put(e["img_right"], width / 2, 0)
    put(e["top"], 0, -lid / 2), put(e["bottom"], 0, lid / 2)
    put(e["iris"], dx, dy)
    for k, (a, b) in zip(e["ring"], ((r, 0), (0, r), (-r, 0), (0, -r))):
        put(k, dx + a, dy + b)
    return lm


@pytest.mark.parametrize("name", CASES)
def test_port_matches_client(name):
    args, rx, ry, iris_r, pupil = CASES[name]
    g = cm.draw_rule(landmarks(*args), rg.EYES[0], W, H)
    assert (g["rx"], g["ry"], g["iris_r"]) == pytest.approx((rx, ry, iris_r))
    x = g["cx"] + g["drawn_a"] * g["ux"] + g["drawn_b"] * g["vx"]
    y = g["cy"] + g["drawn_a"] * g["uy"] + g["drawn_b"] * g["vy"]
    assert (x, y) == pytest.approx(pupil)
    assert (g["clamped"], g["reset"]) == (FLAGS.get(name) == "clamped", FLAGS.get(name) == "reset")
    if name != "rotated":   # lid exactly on the floor: rounding decides
        assert g["at_floor"] is (name in ("lids_closed", "reset_flat"))


def test_requested_offset_and_k():
    g = cm.draw_rule(landmarks(40, 14, 0, 6, 7, 0), rg.EYES[0], W, H)
    assert (g["req_a"], g["req_b"]) == pytest.approx((0, 6))
    assert g["k"] == pytest.approx((6 / 3.5) ** 2) and g["drawn_b"] == pytest.approx(3.5)
    assert cm.draw_rule(landmarks(40, 8, 3, 5, 10, 0), rg.EYES[0], W, H)["k"] is None


def test_edge_distance():
    assert cm.edge_distance(0, 0, 20, 10) == pytest.approx(10, abs=0.01)
    assert cm.edge_distance(0, 7, 20, 10) == pytest.approx(3, abs=0.01)
    assert cm.edge_distance(0, 12, 20, 10) == pytest.approx(-2, abs=0.01)


def test_windows_and_table():
    def cal(t, proto, stage, event, pos=None, target=None):
        return {"type": "cal", "t": t, "proto": proto, "stage": stage, "event": event, "pos": pos, "target": target}

    recs = [cal(0, "B", "segment", "start"), cal(0, "B", "grid", "start", 1, "code"), cal(1000, "B", "grid", "end", 1, "code"),
            cal(1000, "B", "segment", "end"), cal(2000, "R", "segment", "start"),
            cal(2000, "R", "grid", "start", 8, "dot"), cal(3000, "R", "grid", "end", 8, "dot"),
            cal(3000, "R", "offscreen", "start", None, "phone_desk"), cal(4000, "R", "offscreen", "end", None, "phone_desk"),
            cal(4000, "R", "segment", "end")]
    wins = cm.windows(recs, "BR")
    assert wins == [("B grid", 0, 1000), ("R grid bottom", 2500, 3000), ("R phone", 3500, 4000)]
    t = np.array([100.0, 600.0, 2400.0, 2600.0])
    eyes = [{"width": 40, "at_floor": False, "clamped": c, "reset": False, "req_b": 8, "drawn_b": 4,
             "touching": True, "touching_1px": True} for c in (True, False)]
    data = {"t": t, "face": np.ones(4, bool), "openness": np.full(4, 0.5),
            **cm.stack([eyes] * 4, ("width", "at_floor", "clamped", "reset", "req_b", "drawn_b", "touching", "touching_1px"))}
    rows = {r["row"]: r for r in cm.table(wins, data, data)}
    assert rows["B grid"]["frames"] == 2 and rows["R grid bottom"]["frames"] == 1 and rows["A grid"]["frames"] == 0
    assert rows["B grid"]["pct_clamped"] == 50
    assert (rows["B grid"]["med_requested_v"], rows["B grid"]["med_drawn_v"]) == (0.2, 0.1)
