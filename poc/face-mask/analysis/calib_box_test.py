"""Box baseline: the same calibration as the formula, but no formula. Masked video only.

    python calib_box_test.py <recording folder> [<recording folder> ...]

For each calibration (A dots, B typed lines; the 9 points of calib_map_test / calib_sort_test) and each of the four masked
signals, the box is the range of the 9 calibration points; margin m widens each side by m x that range. A frame is
"screen" if all four signals are inside the box, otherwise "away". Scoring as calib_rescore.py: delay 1.5 s, frame level,
direction-free; cells = dots called screen, second screen / phone / above away; keyboard away is reported, not ruled.
Rule (fixed before running, level 70%): per calibration, count the runs with a working setting for the box and for M1r
(from out/calib_rescore/cells.csv, same margins); the formula adds something if M1r works on more runs than the box.
Output: out/calib_box_test/.
"""
from __future__ import annotations

import csv
import sys

import numpy as np

import calib_eval as ce
import calib_fixation_compare as fc
import calib_map_test as mt
import calib_rescore as rs
import calib_sort_test as st
import scripted_common as sc_

SOURCE = "masked"
MARGINS = mt.MARGINS
FIXED_MARGIN = 0.15
LEVEL = 70
CALIBRATIONS = st.METHODS
NUMBERS = ("dots_screen", "second_screen_away", "phone_away", "above_away", "keyboard_away")


def box(points: np.ndarray, margin: float) -> tuple[np.ndarray, np.ndarray]:
    """(low, high) per signal: the range of the calibration points, widened on each side by margin x range."""
    lo, hi = points.min(axis=0), points.max(axis=0)
    return lo - margin * (hi - lo), hi + margin * (hi - lo)


def away_frames(frames: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> np.ndarray:
    """Away unless all four signals are inside the box (edges count as inside)."""
    return ~np.all((frames >= lo) & (frames <= hi), axis=1)


def box_away(frames_by_look: dict, points: np.ndarray, margin: float) -> dict:
    lo, hi = box(points, margin)
    return {look: (len(v), 100 * float(away_frames(v, lo, hi).mean()) if len(v) else float("nan"))
            for look, (v, _) in frames_by_look.items()}


def analyse(folder: str) -> list[dict]:
    sidecar, records = ce.find_recording(folder)
    order = records[0]["order"]
    src = mt.load_sources(sidecar, records)[SOURCE]
    items = fc.grid_items(records, order)
    windows = ce.windows_from_records(records, order)
    frames = st.reference_frames(src, src["sig"], mt.delayed(windows, rs.DELAY))[0]
    name, rows = sc_.session_id(sidecar), []
    for method in CALIBRATIONS:
        points = st.calibration_points(src, src["sig"], items, windows, method)[:9]
        if not np.all(np.isfinite(points)):
            raise ce.EvalError(f"{name}: calibration {method} has missing points")
        for margin in MARGINS:
            rows.append(rs.row_from(name, SOURCE, f"box {method}", f"margin {margin:g}", box_away(frames, points, margin)))
    return rows


def read_m1r() -> list[dict]:
    path = sc_.OUT_DIR / "calib_rescore" / "cells.csv"
    if not path.exists():
        raise ce.EvalError(f"{path} is missing: run calib_rescore.py first")
    out = []
    with path.open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            if r["source"] == SOURCE and r["method"] in ("M1r A", "M1r B"):
                out.append({**r, **{k: float(r[k]) for k in NUMBERS}})
    return out


def counts(box_rows: list[dict], m1r_rows: list[dict], recordings: tuple) -> list[dict]:
    out = []
    for method in CALIBRATIONS:
        mine = {"box": [r for r in box_rows if r["method"] == f"box {method}" and r["recording"] in recordings],
                "M1r": [r for r in m1r_rows if r["method"] == f"M1r {method}" and r["recording"] in recordings]}
        fixed = f"margin {FIXED_MARGIN:g}"
        row = {"calibration": method, **{f"{k}_any": rs.count_runs(v, LEVEL) for k, v in mine.items()},
               **{f"{k}_fixed": rs.count_runs(v, LEVEL, fixed) for k, v in mine.items()}}
        row["formula_adds"] = row["M1r_any"] > row["box_any"]
        out.append(row)
    return out


def table(box_rows: list[dict], m1r_rows: list[dict], recordings: tuple) -> list[str]:
    fixed = f"margin {FIXED_MARGIN:g}"
    cols = [("Dots + box", "box A", box_rows), ("Dots + formula", "M1r A", m1r_rows),
            ("Typed + box", "box B", box_rows), ("Typed + formula", "M1r B", m1r_rows)]
    names = ("Screen kept", "Second screen caught", "Phone caught", "Above caught", "Keyboard away")
    lines = [f"{'':22}" + "".join(f"{rec[-6:]:^{len(cols) * 17}}" for rec in recordings),
             f"{'':22}" + "".join(f"{label:17}" for _ in recordings for label, _, _ in cols)]
    for key, label in zip(NUMBERS, names):
        line = f"{label:22}"
        for rec in recordings:
            for _, method, rows in cols:
                r = next(x for x in rows if (x["recording"], x["method"], x["setting"]) == (rec, method, fixed))
                line += f"{r[key]:<17.0f}"
        lines.append(line)
    return lines


def run(folders: list[str]) -> None:
    box_rows = [r for folder in folders for r in analyse(folder)]
    out = sc_.OUT_DIR / "calib_box_test"
    out.mkdir(parents=True, exist_ok=True)
    ce.write_csv(out / "cells.csv", box_rows, list(rs.ROW_COLUMNS))
    names = {r["recording"] for r in box_rows}
    if not all(rec in names for rec in rs.RULE_RECORDINGS):
        print(f"written to {out} (the rule needs all of {rs.RULE_RECORDINGS})")
        return
    m1r_rows = read_m1r()
    result = counts(box_rows, m1r_rows, rs.RULE_RECORDINGS)
    ce.write_csv(out / "rule_counts.csv", result, ["calibration", "box_any", "M1r_any", "box_fixed", "M1r_fixed", "formula_adds"])
    print(f"masked, margin {FIXED_MARGIN:g}, d = {rs.DELAY:g}, %\n" + "\n".join(table(box_rows, m1r_rows, rs.RULE_RECORDINGS)))
    print(f"\nruns (of {len(rs.RULE_RECORDINGS)}) with a setting above {LEVEL}% on all four cells: any margin / margin {FIXED_MARGIN:g}")
    for r in result:
        print(f"  {r['calibration']}: box {r['box_any']} / {r['box_fixed']}   formula {r['M1r_any']} / {r['M1r_fixed']}   "
              f"-> formula adds something: {'yes' if r['formula_adds'] else 'no'}")
    print(f"written to {out}")


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: python calib_box_test.py <recording folder> [<recording folder> ...]", file=sys.stderr)
        return 2
    try:
        run(argv[1:])
    except ce.EvalError as e:
        print(f"BOX TEST FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
