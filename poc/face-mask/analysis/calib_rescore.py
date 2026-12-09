"""Direction-free re-scoring of the M1r mapping and the Nov 24 baseline: each moment is screen, keyboard or away.

    python calib_rescore.py <recording folder> [<recording folder> ...]

Delay 1.5 s, masked and raw sources. M1r (calib_map_test.py, methods A and B, fixed margins only): a frame is away when
its estimated point is outside the screen plus margin on any side. Baseline (calib_baseline_test.py, frame level): a frame
is away when it is flagged. Cells, in % of scored frames: dots called screen (not away), second screen away, phone away,
above away; keyboard away is reported separately and is not part of the rule.
Rule, fixed before running: a setting works on a run when all four cells are above the level (70%; 50% also reported).
Per method, count the runs (of RULE_RECORDINGS) with at least one working setting, and with the fixed middle setting
(baseline k = 3.0, M1r margin 0.15). The formula stays the main gaze method only if M1r B works on more runs than the
baseline for the masked source (level 70%). Output: out/calib_rescore/. No new fitting.
"""
from __future__ import annotations

import sys

import numpy as np

import calib_baseline_test as cb
import calib_eval as ce
import calib_fixation_compare as fc
import calib_map_test as mt
import calib_sort_test as st
import scripted_common as sc_

DELAY = 1.5
SOURCES = ("masked", "raw")
RULE_RECORDINGS = cb.RULE_RECORDINGS
LEVELS = (70, 50)
RULE_CELLS = ("dots", "second screen", "phone", "above")
KEYBOARD = "keyboard"
FIXED = {"baseline": "k=3", "M1r A": "margin 0.15", "M1r B": "margin 0.15"}
METHODS = tuple(FIXED)
ROW_COLUMNS = ("recording", "source", "method", "setting", "dots_screen", "second_screen_away", "phone_away", "above_away",
               "keyboard_away", "n_dots", "n_second_screen", "n_phone", "n_above", "n_keyboard")


def row_from(name: str, source: str, method: str, setting: str, away: dict) -> dict:
    """away: look -> (n_frames, % away)."""
    return {"recording": name, "source": source, "method": method, "setting": setting,
            "dots_screen": 100 - away["dots"][1], "second_screen_away": away["second screen"][1],
            "phone_away": away["phone"][1], "above_away": away["above"][1], "keyboard_away": away[KEYBOARD][1],
            "n_dots": away["dots"][0], "n_second_screen": away["second screen"][0], "n_phone": away["phone"][0],
            "n_above": away["above"][0], "n_keyboard": away[KEYBOARD][0]}


def m1r_away(estimates: dict, margin: float) -> dict:
    """Away = outside the screen plus margin on any side."""
    out = {}
    for look, est in estimates.items():
        got = mt.cell(est, margin, look)
        out[look] = (got["n_frames"], 100 - got["pct_screen"])
    return out


def baseline_away(cells: list[dict], source: str, k: float) -> dict:
    """Frame-level flags of calib_baseline_test at the scoring delay."""
    return {r["look"]: (r["n_frames"], r["pct_flagged"]) for r in cells
            if (r["source"], r["k"], r["delay"], r["version"]) == (source, k, DELAY, "frame")}


def works(row: dict, level: float) -> bool:
    return all(row[key] > level for key in ("dots_screen", "second_screen_away", "phone_away", "above_away"))


def count_runs(rows: list[dict], level: float, setting: str | None = None) -> int:
    """Runs with a working setting (any, or only `setting`). rows: one method and source, runs mixed."""
    by_run: dict = {}
    for r in rows:
        if setting is None or r["setting"] == setting:
            by_run.setdefault(r["recording"], []).append(works(r, level))
    return sum(any(v) for v in by_run.values())


def analyse(folder: str) -> list[dict]:
    sidecar, records = ce.find_recording(folder)
    header, order = records[0], records[0]["order"]
    sources = mt.load_sources(sidecar, records)
    items = fc.grid_items(records, order)
    windows = ce.windows_from_records(records, order)
    aspect = header["screen"]["height"] / header["screen"]["width"]
    base = cb.analyse(folder)
    name, rows = base["name"], []
    for source in SOURCES:
        src = sources[source]
        frames = st.reference_frames(src, src["sig"], mt.delayed(windows, DELAY))[0]
        for k in cb.KS:
            rows.append(row_from(name, source, "baseline", f"k={k:g}", baseline_away(base["cells"], source, k)))
        for method in st.METHODS:
            points = st.calibration_points(src, src["sig"], items, windows, method)[:9]
            estimates = mt.evaluate(points, frames, aspect)["M1r"]["estimates"]
            for margin in mt.MARGINS:
                rows.append(row_from(name, source, f"M1r {method}", f"margin {margin:g}", m1r_away(estimates, margin)))
    return rows


def rule_rows(rows: list[dict]) -> list[dict]:
    out = []
    for source in SOURCES:
        for method in METHODS:
            mine = [r for r in rows if r["source"] == source and r["method"] == method and r["recording"] in RULE_RECORDINGS]
            out.append({"source": source, "method": method,
                        **{f"any_setting_{lv}": count_runs(mine, lv) for lv in LEVELS},
                        **{f"fixed_setting_{lv}": count_runs(mine, lv, FIXED[method]) for lv in LEVELS}})
    return out


def decision(counts: list[dict]) -> str:
    get = {(c["source"], c["method"]): c for c in counts}
    formula, base = get[("masked", "M1r B")]["any_setting_70"], get[("masked", "baseline")]["any_setting_70"]
    return "formula" if formula > base else "baseline"


def fmt(r: dict) -> str:
    return (f"{r['dots_screen']:.0f}·{r['second_screen_away']:.0f}·{r['phone_away']:.0f}·{r['above_away']:.0f}"
            f" ({r['keyboard_away']:.0f})")


def run(folders: list[str]) -> None:
    rows = [r for folder in folders for r in analyse(folder)]
    out = sc_.OUT_DIR / "calib_rescore"
    out.mkdir(parents=True, exist_ok=True)
    ce.write_csv(out / "cells.csv", rows, list(ROW_COLUMNS))
    if not all(any(r["recording"] == name for r in rows) for name in RULE_RECORDINGS):
        print(f"written to {out} (the rule needs all of {RULE_RECORDINGS})")
        return
    counts = rule_rows(rows)
    ce.write_csv(out / "rule_counts.csv", counts, ["source", "method", *(f"any_setting_{lv}" for lv in LEVELS),
                                                   *(f"fixed_setting_{lv}" for lv in LEVELS)])
    print("cells: dots called screen · second screen away · phone away · above away (keyboard away), % at d = 1.5")
    for source in SOURCES:
        print(f"\n{source}")
        print(f"{'':22}" + "".join(f"{name[-6:]:26}" for name in RULE_RECORDINGS))
        for method in METHODS:
            line = f"{method + ' ' + FIXED[method]:22}"
            for name in RULE_RECORDINGS:
                r = next(x for x in rows if (x["recording"], x["source"], x["method"], x["setting"]) == (name, source, method, FIXED[method]))
                line += f"{fmt(r):26}"
            print(line)
    print("\nruns (of 3) with a working setting: any of the settings / the fixed middle setting")
    for c in counts:
        print(f"  {c['source']:7}{c['method']:9} >70%: {c['any_setting_70']} / {c['fixed_setting_70']}   "
              f">50%: {c['any_setting_50']} / {c['fixed_setting_50']}")
    verdict = decision(counts)
    print(f"\ndecision (masked, 70%): M1r B on {next(c for c in counts if (c['source'], c['method']) == ('masked', 'M1r B'))['any_setting_70']} "
          f"runs, baseline on {next(c for c in counts if (c['source'], c['method']) == ('masked', 'baseline'))['any_setting_70']} -> main gaze method: {verdict}")
    with (out / "decision.txt").open("w", encoding="utf-8") as fh:
        fh.write(f"main gaze method: {verdict}\n")
    print(f"written to {out}")


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: python calib_rescore.py <recording folder> [<recording folder> ...]", file=sys.stderr)
        return 2
    try:
        run(argv[1:])
    except ce.EvalError as e:
        print(f"RESCORE FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
