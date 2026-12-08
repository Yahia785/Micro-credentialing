"""Test-retest of the calibration across recordings, and the M1r headline cells of each recording side by side.

    python calib_retest.py <recording folder> <recording folder> [...]

For every pair of recordings: how far each target's calibration point moved (in wobbles: the mean of the two runs' own
wobbles), and how far apart the two runs' M1r models put the same calibration frames (both runs' frames, median per
target; screen units). Output: out/calib_retest/.
"""
from __future__ import annotations

import itertools
import sys

import numpy as np

import calib_eval as ce
import calib_fixation_compare as fc
import calib_map_test as mt
import calib_sort_test as st
import scripted_common as sc_

MODEL = "M1r"
MARGINS = (("fixed", 0.10), ("fixed", 0.15), ("fixed", 0.20), ("accuracy_x", 1.0))


def calibration_frames(src: dict, items: dict, method: str) -> list[np.ndarray]:
    """The frames behind each of the 9 calibration points (the rule of calib_sort_test.calibration_points)."""
    valid = st.valid_frames(src)
    out = []
    for pos in ce.POSITIONS:
        item = items[method]["items"][pos]
        out.append(src["sig"][fc.late_frames(src["t"], valid, item["first_key"], item["start"], item["end"], method)])
    return out


def point_shift(a: dict, b: dict) -> tuple[np.ndarray, np.ndarray]:
    """(9 x 4 shift in wobbles, the mean wobble used)."""
    wobble = (a["wobble"] + b["wobble"]) / 2
    return np.abs(a["points"] - b["points"]) / wobble, wobble


def model_shift(a: dict, b: dict, aspect: float) -> np.ndarray:
    """9 x 3: median |x|, |y| and distance between the two models' estimates of both runs' calibration frames."""
    out = []
    for fa, fb in zip(a["frames"], b["frames"]):
        v = np.concatenate([fa, fb])
        d = mt.estimate(a["fit"], v) - mt.estimate(b["fit"], v)
        out.append(np.median(np.stack([np.abs(d[:, 0]), np.abs(d[:, 1]), np.hypot(d[:, 0], d[:, 1] * aspect)], axis=1), axis=0))
    return np.array(out)


def load(folder: str) -> dict:
    sidecar, records = ce.find_recording(folder)
    header, order = records[0], records[0]["order"]
    sources = mt.load_sources(sidecar, records)
    items = fc.grid_items(records, order)
    windows = ce.windows_from_records(records, order)
    aspect = header["screen"]["height"] / header["screen"]["width"]
    runs, headline = {}, []
    for source in mt.SOURCES:
        src = sources[source]
        wobble = fc.reference(records, order, src)["wobble"]
        for method in st.METHODS:
            points = st.calibration_points(src, src["sig"], items, windows, method)[:9]
            if not np.all(np.isfinite(points)):
                raise ce.EvalError(f"{folder}: {source} {method} has missing calibration points")
            runs[(source, method)] = {"points": points, "wobble": wobble, "fit": mt.fit(points, mt.TARGETS, MODEL),
                                      "frames": calibration_frames(src, items, method)}
            for d in mt.DELAYS:
                frames = st.reference_frames(src, src["sig"], mt.delayed(windows, d))[0]
                res = mt.evaluate(points, frames, aspect)[MODEL]
                for kind, value in MARGINS:
                    cells = {r["look"]: r for r in res["sorting"] if (r["margin_kind"], r["margin_value"]) == (kind, value)}
                    headline.append({"recording": sc_.session_id(sidecar), "source": source, "method": method, "delay": d,
                                     "margin_kind": kind, "margin_value": value, "margin": cells["dots"]["margin"],
                                     **{k: cells[k]["pct_correct"] for k in st.LOOKS},
                                     **{f"n_{k}": cells[k]["n_frames"] for k in st.LOOKS},
                                     "r_dist_mean": res["accuracy"]["dist_mean"], "r_dist_worst": res["accuracy"]["dist_worst"]})
    return {"name": sc_.session_id(sidecar), "aspect": aspect, "runs": runs, "headline": headline}


def run(folders: list[str]) -> None:
    recordings = [load(f) for f in folders]
    shifts, models = [], []
    for a, b in itertools.combinations(recordings, 2):
        if a["aspect"] != b["aspect"]:
            raise ce.EvalError(f"{a['name']} and {b['name']} have different screen aspects")
        for key in a["runs"]:
            tag = {"run_1": a["name"], "run_2": b["name"], "source": key[0], "method": key[1]}
            shift, wobble = point_shift(a["runs"][key], b["runs"][key])
            shifts += [{**tag, "pos": p, **{f"shift_{f}": v for f, v in zip(fc.FIELDS, row)},
                        **{f"wobble_{f}": v for f, v in zip(fc.FIELDS, wobble)}} for p, row in zip(ce.POSITIONS, shift)]
            models += [{**tag, "pos": p, "x": row[0], "y": row[1], "dist": row[2]}
                       for p, row in zip(ce.POSITIONS, model_shift(a["runs"][key], b["runs"][key], a["aspect"]))]
            m = model_shift(a["runs"][key], b["runs"][key], a["aspect"])
            print(f"{a['name'][-15:]} vs {b['name'][-15:]} {key[0]:8}{key[1]}  points (wobbles) "
                  + " ".join(f"{f} {shift[:, i].mean():.1f}/{shift[:, i].max():.1f}" for i, f in enumerate(fc.FIELDS))
                  + f"  M1r x {m[:, 0].mean():.2f} y {m[:, 1].mean():.2f} dist {m[:, 2].mean():.2f}/{m[:, 2].max():.2f}")
    out = sc_.OUT_DIR / "calib_retest"
    out.mkdir(parents=True, exist_ok=True)
    for name, rows in (("point_shift", shifts), ("model_shift", models),
                       ("headline", [r for rec in recordings for r in rec["headline"]])):
        ce.write_csv(out / f"{name}.csv", rows, list(rows[0]))
    print(f"written to {out}")


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: python calib_retest.py <recording folder> <recording folder> [...]", file=sys.stderr)
        return 2
    try:
        run(argv[1:])
    except ce.EvalError as e:
        print(f"RETEST FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
