"""Baseline for the mapping test: the Nov 24 self-calibrated look-away rule, scored like calib_map_test.py.

    python calib_baseline_test.py <recording folder> [<recording folder> ...]

Rule (self_calibrated.detect, imported unchanged): per signal, centre = median and spread = 1.4826 x MAD over the whole
recording; a frame is away when any of the four signals has |z| > k; a look is a run of away frames (gaps under
common.MERGE_GAP_S joined) of at least common.OFFSCREEN_MIN_DURATION_S. Signals are those of calib_eval / calib_map_test
(masked: pupil h/v, nose h/v; raw video "plain" geometry: the same four; sidecar: blendH, blendV, yaw, pitch smoothed).
detect() returns only the looks, so the frame-level flags and z-values come from normal_z(), a mirror of its first lines;
run() stops if the looks rebuilt from those flags differ from detect()'s. R frames and delays: calib_map_test.py.
Cells: dots not flagged, keyboard / second screen / phone / above flagged, in % of scored frames, per frame ("frame") and
only inside a look of at least 1.5 s ("run"). Output: out/calib_baseline_test/<recording>/ and comparison files.
"""
from __future__ import annotations

import csv
import sys

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import calib_map_test as mt  # noqa: E402
import calib_sort_test as st  # noqa: E402
import common  # noqa: E402
import scripted_common as sc_  # noqa: E402
import self_calibrated as sc  # noqa: E402

KS = sc.KS
VERSIONS = ("frame", "run")
LOOKS = st.LOOKS
COLORS = dict(zip(LOOKS, ("#0072B2", "#000000", "#D55E00", "#CC79A7", "#009E73")))
RULE_RECORDINGS = ("calib-ABR-20261207-150237", "calib-ABR-20261208-095757", "calib-ABR-20261208-100133")
RULE_DELAY = 1.5
RULE_LEVELS = (50, 70)
PLOT_K, PLOT_SOURCES = 3.0, ("masked", "raw")
M1R_PICKS = (("fixed", 0.10), ("fixed", 0.15), ("fixed", 0.20), ("accuracy_x", 1.0))
CELL_COLUMNS = ("source", "k", "delay", "version", "look", "n_frames", "pct_flagged", "pct_correct")


# ---- the rule ----------------------------------------------------------------------------------------------------

def normal_z(sigs: dict) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(z 4 x n, centre, spread) exactly as the first lines of self_calibrated.detect; NaN where a signal has under 10 values."""
    z = np.full((len(sigs), len(next(iter(sigs.values())))), np.nan)
    centre, spread = np.full(len(sigs), np.nan), np.full(len(sigs), np.nan)
    for i, v in enumerate(sigs.values()):
        ok = np.isfinite(v)
        if ok.sum() < 10:
            continue
        centre[i] = np.median(v[ok])
        spread[i] = 1.4826 * np.median(np.abs(v[ok] - centre[i]))
        if spread[i] > 0:
            z[i] = (v - centre[i]) / spread[i]
    return z, centre, spread


def away_frames(z: np.ndarray, found: np.ndarray, k: float) -> np.ndarray:
    return found & (np.where(np.isfinite(z), np.abs(z), -1.0).max(axis=0) > k)


def runs_of(t: np.ndarray, away: np.ndarray) -> list[list[float]]:
    out, start = [], None
    for j in range(len(t)):
        if away[j] and start is None:
            start = j
        if start is not None and not away[j]:
            out.append([t[start], t[j - 1]])
            start = None
    if start is not None:
        out.append([t[start], t[-1]])
    return out


def run_frames(t: np.ndarray, looks: list[dict]) -> np.ndarray:
    inside = np.zeros(len(t), bool)
    for look in looks:
        inside |= (t >= look["start"]) & (t <= look["end"])
    return inside


def check_against_detect(t: np.ndarray, away: np.ndarray, looks: list[dict]) -> None:
    rebuilt = common.merge_and_filter(runs_of(t, away), common.OFFSCREEN_MIN_DURATION_S)
    if [(a, b) for a, b in rebuilt] != [(look["start"], look["end"]) for look in looks]:
        raise ce.EvalError("the frame flags do not rebuild the looks of self_calibrated.detect")


# ---- scoring -----------------------------------------------------------------------------------------------------

def cells(frames: dict, column: int, dots_normal: bool = True) -> dict:
    """look -> (n_frames, % flagged, % correct) from column `column` (1 = flagged) of the per-frame matrices."""
    out = {}
    for look, (m, _) in frames.items():
        n = len(m)
        flagged = 100 * float(np.mean(m[:, column])) if n else float("nan")
        out[look] = (n, flagged, 100 - flagged if look == "dots" and dots_normal else flagged)
    return out


def direction(frames: dict, k: float, names: tuple) -> list[dict]:
    """Share of each look's frames in which a signal is beyond +k or -k (z columns follow the two flag columns)."""
    rows = []
    for look, (m, _) in frames.items():
        for i, name in enumerate(names):
            z = m[:, 2 + i]
            rows += [{"look": look, "signal": name, "sign": sign, "pct_frames": 100 * float(np.mean(sel)) if len(z) else float("nan")}
                     for sign, sel in (("+", z > k), ("-", z < -k))]
    return rows


def best_of(rows: dict) -> str:
    return max(rows, key=lambda key: np.mean([rows[key][look] for look in LOOKS]))


def count_rule(by_run: dict, level: float) -> int:
    """Recordings with at least one setting whose five cells are all above `level`. by_run: recording -> {setting: {look: pct}}."""
    return sum(any(all(v[look] > level for look in LOOKS) for v in settings.values()) for settings in by_run.values())


# ---- one recording -----------------------------------------------------------------------------------------------

def analyse(folder: str) -> dict:
    sidecar, records = ce.find_recording(folder)
    header, order = records[0], records[0]["order"]
    sources = mt.load_sources(sidecar, records)
    windows = ce.windows_from_records(records, order)
    out = {"name": sc_.session_id(sidecar), "cells": [], "direction": [], "normal": [], "plots": []}
    for source in mt.SOURCES:
        src = sources[source]
        names = ce.SOURCE_FIELDS[source]
        t_s = src["t"] / 1000.0
        sigs = {n: src["sig"][:, i] for i, n in enumerate(names)}
        z, centre, spread = normal_z(sigs)
        out["normal"] += [{"source": source, "signal": n, "centre": c, "spread": s} for n, c, s in zip(names, centre, spread)]
        for k in KS:
            away = away_frames(z, src["face"], k)
            looks = sc.detect(t_s, sigs, src["face"], k)
            check_against_detect(t_s, away, looks)
            matrix = np.column_stack([away, run_frames(t_s, looks), z.T])
            for d in mt.DELAYS:
                frames = st.reference_frames(src, matrix, mt.delayed(windows, d))[0]
                for version, column in zip(VERSIONS, (0, 1)):
                    out["cells"] += [{"source": source, "k": k, "delay": d, "version": version, "look": look,
                                      "n_frames": n, "pct_flagged": f, "pct_correct": c}
                                     for look, (n, f, c) in cells(frames, column).items()]
                out["direction"] += [{"source": source, "k": k, "delay": d, **r} for r in direction(frames, k, names)]
                if source in PLOT_SOURCES and k == PLOT_K and d == RULE_DELAY:
                    before = st.reference_frames(src, matrix, mt.skipped_start(windows, d))[0]
                    out["plots"].append((source, frames, before, names, k))
    return out


def plot(path, title: str, frames: dict, before: dict, names: tuple, k: float) -> None:
    fig, axes = plt.subplots(1, 2, figsize=(17, 8))
    for ax, (cx, cy), kind in zip(axes, ((0, 1), (2, 3)), ("eyes", "head")):
        for look in LOOKS:
            for data, alpha in ((before[look][0], 0.10), (frames[look][0], 0.5)):
                if len(data):
                    ax.scatter(data[:, 2 + cx], data[:, 2 + cy], s=8, color=COLORS[look], alpha=alpha,
                               label=look if alpha > 0.1 else None)
        ax.add_patch(plt.Rectangle((-k, -k), 2 * k, 2 * k, fill=False, lw=1.5, ls="--"))
        ax.axhline(0, color="#999999", lw=0.5)
        ax.axvline(0, color="#999999", lw=0.5)
        ax.set_xlabel(f"{names[cx]} (spreads from the normal)")
        ax.set_ylabel(f"{names[cy]} (spreads from the normal; down = larger)")
        ax.invert_yaxis()
        ax.set_title(f"{kind} (box = normal zone, +-{k:g})")
        ax.grid(alpha=0.3)
    axes[0].legend(loc="best", fontsize=9)
    fig.suptitle(title)
    fig.tight_layout()
    fig.savefig(path, dpi=100)
    plt.close(fig)


# ---- comparison with M1r ---------------------------------------------------------------------------------------------

def read_m1r(name: str) -> dict:
    """{(source, delay): {(method, kind, value): {look: pct_correct}}} from the existing calib_map_test results."""
    out: dict = {}
    with (sc_.OUT_DIR / "calib_map_test" / name / "sorting.csv").open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            if r["model"] == "M1r":
                key = (r["source"], float(r["delay"]))
                out.setdefault(key, {}).setdefault((r["method"], r["margin_kind"], float(r["margin_value"])), {})[r["look"]] = \
                    float(r["pct_correct"])
    return out


def baseline_settings(result: dict, source: str, delay: float) -> dict:
    """{(k, version): {look: pct_correct}} for one source and delay."""
    out: dict = {}
    for r in result["cells"]:
        if r["source"] == source and r["delay"] == delay:
            out.setdefault((r["k"], r["version"]), {})[r["look"]] = r["pct_correct"]
    return out


def margin_label(kind: str, value: float) -> str:
    return f"{value:g}x accuracy" if kind == "accuracy_x" else f"{value:g}"


def comparison_rows(result: dict, m1r: dict) -> list[dict]:
    rows = []
    for source in mt.SOURCES:
        for d in mt.DELAYS:
            base = baseline_settings(result, source, d)
            entries = []
            for version in VERSIONS:
                mine = {key: v for key, v in base.items() if key[1] == version}
                entries += [(f"baseline best k ({version})", f"k={best_of(mine)[0]:g}", mine[best_of(mine)]),
                            (f"baseline k=3.0 ({version})", "k=3", mine[(3.0, version)])]
            for method in st.METHODS:
                mine = {key: v for key, v in m1r[(source, d)].items() if key[0] == method}
                best = best_of(mine)
                entries += [(f"M1r {method} best margin", f"margin {margin_label(*best[1:])}", mine[best]),
                            (f"M1r {method} margin 0.15", "margin 0.15", mine[(method, "fixed", 0.15)])]
            rows += [{"recording": result["name"], "source": source, "delay": d, "entry": e, "setting": s,
                      **{look: v[look] for look in LOOKS}, "mean_of_five": float(np.mean([v[look] for look in LOOKS]))}
                     for e, s, v in entries]
    return rows


def rule_counts(results: dict, m1r: dict) -> list[dict]:
    """Per source and level: recordings (of RULE_RECORDINGS) with a setting that has all five cells above the level."""
    rows = []
    for source in PLOT_SOURCES:
        sets = {"baseline": {}, "baseline frame": {}, "baseline run": {}, "M1r": {}, "M1r A": {}, "M1r B": {}}
        for name in RULE_RECORDINGS:
            base = baseline_settings(results[name], source, RULE_DELAY)
            mine = m1r[name][(source, RULE_DELAY)]
            sets["baseline"][name] = base
            sets["baseline frame"][name] = {k: v for k, v in base.items() if k[1] == "frame"}
            sets["baseline run"][name] = {k: v for k, v in base.items() if k[1] == "run"}
            sets["M1r"][name] = mine
            sets["M1r A"][name] = {k: v for k, v in mine.items() if k[0] == "A"}
            sets["M1r B"][name] = {k: v for k, v in mine.items() if k[0] == "B"}
        for method, by_run in sets.items():
            rows.append({"source": source, "method": method, "settings_per_run": len(next(iter(by_run.values()))),
                         **{f"runs_above_{level}": count_rule(by_run, level) for level in RULE_LEVELS}})
    return rows


# ---- run ---------------------------------------------------------------------------------------------------------------

def run(folders: list[str]) -> None:
    results = {}
    for folder in folders:
        r = analyse(folder)
        results[r["name"]] = r
        out = sc_.OUT_DIR / "calib_baseline_test" / r["name"]
        out.mkdir(parents=True, exist_ok=True)
        ce.write_csv(out / "cells.csv", r["cells"], list(CELL_COLUMNS))
        ce.write_csv(out / "direction.csv", r["direction"], ["source", "k", "delay", "look", "signal", "sign", "pct_frames"])
        ce.write_csv(out / "normal.csv", r["normal"], ["source", "signal", "centre", "spread"])
        for source, frames, before, names, k in r["plots"]:
            plot(out / f"{source}_d{RULE_DELAY:.1f}_k{k:.1f}.png", f"{r['name']}: {source}, delay {RULE_DELAY:g} s, k {k:g}",
                 frames, before, names, k)
        print(f"{r['name']}: done")
    m1r = {name: read_m1r(name) for name in results}
    top = sc_.OUT_DIR / "calib_baseline_test"
    comparison = [row for name, r in results.items() for row in comparison_rows(r, m1r[name])]
    ce.write_csv(top / "comparison.csv", comparison, ["recording", "source", "delay", "entry", "setting", *LOOKS, "mean_of_five"])
    if all(name in results for name in RULE_RECORDINGS):
        counts = rule_counts(results, m1r)
        ce.write_csv(top / "rule_counts.csv", counts, ["source", "method", "settings_per_run", *(f"runs_above_{lv}" for lv in RULE_LEVELS)])
        print(f"\nrule at d = {RULE_DELAY:g}: recordings (of {len(RULE_RECORDINGS)}) with a setting whose five cells are all above the level")
        for c in counts:
            print(f"  {c['source']:7}{c['method']:16} settings per run {c['settings_per_run']:3}  >50%: {c['runs_above_50']}  >70%: {c['runs_above_70']}")
    print(f"written to {top}")


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: python calib_baseline_test.py <recording folder> [<recording folder> ...]", file=sys.stderr)
        return 2
    try:
        run(argv[1:])
    except ce.EvalError as e:
        print(f"BASELINE TEST FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
