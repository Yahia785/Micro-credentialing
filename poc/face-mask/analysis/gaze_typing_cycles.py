"""Gaze + typing pauses vs gaze alone, on the four unscripted Nov 24 real-typing recordings (research, rough first measurements).

    python gaze_typing_cycles.py <folder> [--rebuild]     # folder = recordings/code-essay-20261124
    python gaze_typing_cycles.py --selftest

Nothing here changes the other analysis scripts: it imports from them. Only numbers are written (no frame, no image of a face),
to out/gaze_typing/ (git-ignored). Held-out scripted sessions are never read: a sidecar whose header has a "script" block is refused.

Gaze (self-calibrated): per session and signal, centre = median, spread = 1.4826 x MAD (same z as self_calibrated.detect);
a frame is away when any |z| > k; a look = run of away frames of at least LOOK_MIN_S (0.2 s). Frames without a face end a run.
Sources: "masked geometry" (masked_gaze.py: pupil_h, pupil_v, nose_h, nose_v), "raw geometry" (raw_geometry.py, plain = unsmoothed,
not clamped: same four signals), "raw mediapipe" (raw_gaze.py: blendH, blendV, yaw, pitch).
Time shift: lag (ms, from the sidecar, best_lag as in compare_gaze_sources.py: masked pupil_h vs sidecar gazeH, raw gazeH vs sidecar
gazeHRaw) added to the video timestamps if |lag| > 100 ms; every analysis is also run without it. Raw geometry and raw mediapipe use the raw lag.

Typing (no calibration needed): pause = gap > PAUSE_S between consecutive key presses (any category); input key = char, space, enter
(keys_literature.INPUT_CATS). Cycle = a look that overlaps a pause by >= OVERLAP_S and whose pause ends with an input key no later than
AFTER_S after the look ends. A pause is used by at most one cycle and a look gives at most one cycle (the first qualifying unused pause).
Gaze-only event = every look. Frequency = WINDOW_S window sliding in STEP_S steps (full windows only), events counted by start time;
positions with count >= threshold are flagged, overlapping flagged positions merge into one stretch.
15 s windows: same boundaries as keys_literature.collect (from 0, pieces under 10 s dropped); looks / cycles counted by start time, pauses by start.
"""
from __future__ import annotations

import csv
import json
import sys
import time
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

import common  # noqa: E402
import compare_gaze_sources as cg  # noqa: E402
import keys_literature as kl  # noqa: E402
import raw_gaze  # noqa: E402
import raw_geometry  # noqa: E402
import scripted_common as sc_  # noqa: E402

OUT = sc_.OUT_DIR / "gaze_typing"
DERIVED = OUT / "derived"
KS = (2.0, 2.5, 3.0, 3.5, 4.0)
THRESHOLDS = (2, 3, 4, 5, 6)
LOOK_MIN_S = 0.2
MERGE_GAP_S = 0.0           # strict: no joining of nearby runs (sensitivity with common.MERGE_GAP_S is reported separately)
PAUSE_S = 1.0
OVERLAP_S = 0.2
AFTER_S = 3.0
WINDOW_S = 60.0
STEP_S = 5.0
SEG_S = 15.0
SEG_MIN_S = 10.0
LAG_FIX_MS = cg.LAG_FIX_THRESHOLD_MS
INPUT_CATS = kl.INPUT_CATS
SOURCES = ("masked geometry", "raw geometry", "raw mediapipe")
SIGNALS = {"masked geometry": ("pupil_h", "pupil_v", "nose_h", "nose_v"), "raw geometry": ("pupil_h", "pupil_v", "nose_h", "nose_v"),
           "raw mediapipe": ("blendH", "blendV", "yaw", "pitch")}
GEOM_COLUMNS = {"pupil_h": "plain_pupil_h", "pupil_v": "plain_pupil_v", "nose_h": "nose_h", "nose_v": "nose_v"}
TAG_SC = "(self-calibrated)"
TAG_NC = "(no calibration needed)"


# ---------------------------------------------------------------------------------------------------------------
# pure functions (selftest covers these)
def detect_looks(t: np.ndarray, sigs: dict[str, np.ndarray], found: np.ndarray, k: float, min_s: float = LOOK_MIN_S,
                 merge_gap: float = MERGE_GAP_S) -> tuple[list[dict], np.ndarray]:
    """Self-calibrated looks (z as in self_calibrated.detect). Returns (looks, away mask over the source's frames)."""
    z = []
    for v in sigs.values():
        ok = np.isfinite(v)
        if ok.sum() < 10:
            continue
        centre = np.median(v[ok])
        spread = 1.4826 * np.median(np.abs(v[ok] - centre))
        if spread > 0:
            z.append(np.where(ok, np.abs(v - centre) / spread, -1.0))
    big = np.max(z, axis=0) if z else np.full(len(t), -1.0)
    away = found & (big > k)
    runs, start, last = [], None, None
    for j in range(len(t)):
        if away[j]:
            start = j if start is None else start
            last = j
        elif start is not None:
            runs.append([float(t[start]), float(t[last])])
            start = None
    if start is not None:
        runs.append([float(t[start]), float(t[last])])
    merged: list[list[float]] = []
    for r in runs:
        if merged and r[0] - merged[-1][1] < merge_gap:
            merged[-1][1] = r[1]
        else:
            merged.append(list(r))
    return [{"start": a, "end": b} for a, b in merged if b - a >= min_s], away


def pauses_of(press_times: list[float], press_cats: list[str], min_gap: float = PAUSE_S) -> list[dict]:
    """Gaps > min_gap between consecutive presses (any category). ends_input = the press that ends the pause is an input key."""
    out = []
    for i in range(len(press_times) - 1):
        a, b = press_times[i], press_times[i + 1]
        if b - a > min_gap:
            out.append({"start": a, "end": b, "ends_input": press_cats[i + 1] in INPUT_CATS})
    return out


def find_cycles(looks: list[dict], pauses: list[dict], overlap: float = OVERLAP_S, after: float = AFTER_S) -> list[dict]:
    """Looks (in time order) -> cycles. Each pause and each look is used at most once."""
    used: set[int] = set()
    cycles = []
    for lk in sorted(looks, key=lambda l: l["start"]):
        for i, p in enumerate(pauses):
            if i in used or not p["ends_input"]:
                continue
            ov = min(lk["end"], p["end"]) - max(lk["start"], p["start"])
            if ov >= overlap - 1e-9 and p["end"] <= lk["end"] + after + 1e-9:
                used.add(i)
                cycles.append({**lk, "pause_start": p["start"], "pause_end": p["end"]})
                break
    return cycles


def window_counts(times: list[float], duration: float, window: float = WINDOW_S, step: float = STEP_S) -> list[tuple[float, int]]:
    """[(window start, events with start time in [w0, w0 + window))], full windows only."""
    out, w0 = [], 0.0
    while w0 + window <= duration + 1e-9:
        out.append((w0, sum(1 for x in times if w0 <= x < w0 + window)))
        w0 = round(w0 + step, 6)
    return out


def stretches(counts: list[tuple[float, int]], threshold: int, window: float = WINDOW_S) -> list[tuple[float, float]]:
    """Flagged window positions (count >= threshold); overlapping flagged positions merge into one stretch."""
    spans: list[list[float]] = []
    for w0, c in counts:
        if c >= threshold:
            if spans and w0 < spans[-1][1] - 1e-9:
                spans[-1][1] = w0 + window
            else:
                spans.append([w0, w0 + window])
    return [(a, b) for a, b in spans]


def segments_15(duration: float) -> list[tuple[float, float]]:
    out, t0 = [], 0.0
    while t0 < duration - 1e-9:
        t1 = min(t0 + SEG_S, duration)
        if t1 - t0 >= SEG_MIN_S:
            out.append((t0, t1))
        t0 += SEG_S
    return out


# ---------------------------------------------------------------------------------------------------------------
# derived files (numbers only), same readers as the existing scripts, but for unscripted recordings
def build_all(sidecar: Path, header: dict, rebuild: bool) -> dict[str, Path]:
    sid = sc_.session_id(sidecar)
    sib = sc_.sibling_files(sidecar)
    DERIVED.mkdir(parents=True, exist_ok=True)
    paths = {k: DERIVED / f"{sid}.{k}.jsonl" for k in ("masked", "raw", "rawgeom")}
    rec_off = header.get("recorderStartMs") or {}
    todo = [k for k in paths if rebuild or not paths[k].exists()]
    timing = {}
    if "masked" in todo:
        mg = cg.load_masked_module()
        colors = mg.MaskColors.from_options(header.get("maskOptions"))
        t0 = time.time()
        frames = [{"type": "frame", "t": round(t, 4), **{k: (round(v, 5) if isinstance(v, float) else v) for k, v in r.as_dict().items()}}
                  for t, r in mg.analyze_video(sib["masked"], float(rec_off.get("masked") or 0.0), colors)]
        timing["masked"] = time.time() - t0
        _write(paths["masked"], "masked_gaze", sid, frames, timing["masked"])
    if "raw" in todo:
        t0 = time.time()
        frames = [{"type": "frame", "t": round(t, 4), **{k: (round(v, 5) if isinstance(v, float) else v) for k, v in rec.items()}}
                  for t, rec in raw_gaze.analyze_video(sib["raw"], float(rec_off.get("raw") or 0.0), int(header.get("detectLongSide") or 640))]
        timing["raw"] = time.time() - t0
        _write(paths["raw"], "raw_gaze", sid, frames, timing["raw"])
    if "rawgeom" in todo:
        t0 = time.time()
        frames = [{"type": "frame", "t": round(t, 4), "found": f, **{k: (None if v is None else round(v, 5)) for k, v in rec.items()}}
                  for t, f, rec in raw_geometry.analyze_video(sib["raw"], float(rec_off.get("raw") or 0.0), int(header.get("detectLongSide") or 640))]
        timing["rawgeom"] = time.time() - t0
        _write(paths["rawgeom"], "raw_geometry", sid, frames, timing["rawgeom"])
    for k, v in timing.items():
        print(f"    built {k}: {v:.0f} s wall", flush=True)
    return paths


def _write(path: Path, reader: str, sid: str, frames: list[dict], wall: float) -> None:
    video_s = frames[-1]["t"] - frames[0]["t"] if len(frames) > 1 else 0.0
    meta = {"type": "meta", "reader": reader, "session": sid, "frames": len(frames), "video_s": round(video_s, 2), "wall_s": round(wall, 2)}
    with path.open("w", encoding="utf-8") as fh:
        for rec in [meta, *frames]:
            fh.write(json.dumps(rec) + "\n")


class Rec:
    """One unscripted recording: sidecar, key log, the three derived sources and the lags."""

    def __init__(self, sidecar: Path, rebuild: bool):
        header = sc_.read_header(sidecar)
        if header.get("script"):
            raise PermissionError(f"{sidecar.name}: has a script block (scripted session); not read by this script")
        self.sidecar, self.header = sidecar, header
        self.name = str(header.get("scenario") or "unknown")
        self.sc = common.load_sidecar(sidecar)
        self.duration = float(self.sc.duration_s)
        self.key_version = header.get("keyLogVersion")
        presses, releases, _ = kl.read_keys(sidecar)
        self.presses, self.releases = presses, releases
        self.press_t = [p["t"] for p in presses]
        self.press_cat = [p["cat"] for p in presses]
        paths = build_all(sidecar, header, rebuild)
        self.m_meta, self.m_found, self.m = cg.load_derived(paths["masked"])
        self.r_meta, self.r_found, self.r = cg.load_derived(paths["raw"])
        self.g_meta, self.g_found, self.g = cg.load_derived(paths["rawgeom"])
        fr = self.sc.frames
        self.side_t = np.array([f["t"] / 1000.0 for f in fr])
        self.side_lost = np.array([bool(f.get("lost")) for f in fr])

        def col(n):
            return np.array([np.nan if (f.get("lost") or f.get(n) is None) else f[n] for f in fr], dtype=float)
        self.lag = {}
        for which, src, ref, nm in (("masked", self.m, "gazeH", "pupil_h"), ("raw", self.r, "gazeHRaw", "gazeH")):
            lag, c = cg.best_lag(self.side_t, col(ref), src["t"], src[nm])
            self.lag[which] = {"best_ms": lag, "r": c, "applied_ms": lag if abs(lag) > LAG_FIX_MS else 0.0}
        self.pauses = pauses_of(self.press_t, self.press_cat)

    def source(self, source: str):
        """(t, {signal: values}, found, which-lag)"""
        if source == "masked geometry":
            return self.m["t"], {n: self.m[n] for n in SIGNALS[source]}, self.m_found, "masked"
        if source == "raw geometry":
            return self.g["t"], {n: self.g[c] for n, c in GEOM_COLUMNS.items()}, self.g_found, "raw"
        return self.r["t"], {n: self.r[n] for n in SIGNALS[source]}, self.r_found, "raw"


# ---------------------------------------------------------------------------------------------------------------
def analyse(rec: Rec, source: str, k: float, shifted: bool, merge_gap: float = MERGE_GAP_S) -> dict:
    t, sigs, found, which = rec.source(source)
    shift = rec.lag[which]["applied_ms"] / 1000.0 if shifted else 0.0
    looks, away = detect_looks(t + shift, sigs, found, k, merge_gap=merge_gap)
    cycles = find_cycles(looks, rec.pauses)
    cyc_t = [c["start"] for c in cycles]
    look_t = [l["start"] for l in looks]
    cc, gc = window_counts(cyc_t, rec.duration), window_counts(look_t, rec.duration)
    res = {"looks": looks, "cycles": cycles, "away_share": float(away.sum() / max(len(away), 1)),
           "away_share_found": float(away.sum() / max(int(found.sum()), 1)), "cc": cc, "gc": gc,
           "peak_cycles": max((c for _, c in cc), default=None), "peak_gaze": max((c for _, c in gc), default=None)}
    for th in THRESHOLDS:
        for nm, counts in (("cycles", cc), ("gaze", gc)):
            sp = stretches(counts, th)
            res[f"{nm}_{th}"] = (len(sp), sum(b - a for a, b in sp) / rec.duration if counts else None)
    segs = []
    for a, b in segments_15(rec.duration):
        segs.append({"w0": a, "w1": b, "looks": sum(a <= x < b for x in look_t), "cycles": sum(a <= x < b for x in cyc_t),
                     "pauses_gt1s": sum(a <= p["start"] < b for p in rec.pauses)})
    res["segs"] = segs
    return res


def plot_timeline(rec: Rec, source: str, res: dict, path: Path) -> None:
    fig, ax = plt.subplots(figsize=(9, 3.2))
    for nm, key, col, ls in (("gaze-only events per 60 s", "gc", "#0072B2", "-"), ("cycles per 60 s", "cc", "#D55E00", "-")):
        xs = [w0 + WINDOW_S for w0, _ in res[key]]
        ys = [c for _, c in res[key]]
        if xs:
            ax.step(xs, ys, where="post", color=col, lw=1.8, ls=ls, label=nm)
    for th, ls in ((3, "--"), (4, ":")):
        ax.axhline(th, color="#777777", lw=0.8, ls=ls)
    top = max([c for _, c in res["gc"] + res["cc"]] + [4]) + 1
    for p in rec.pauses:
        ax.axvspan(p["start"], p["end"], ymin=0, ymax=0.06, color="#555555", alpha=0.7, lw=0)
    ax.set_xlim(0, rec.duration)
    ax.set_ylim(0, top)
    ax.set_xlabel("session time (s); a point is the count in the 60 s ending there; grey bars at the bottom = pauses over 1 s")
    ax.set_ylabel("events per 60 s")
    ax.set_title(f"{rec.name}, {source}, k = 3.0, time shift applied {TAG_SC}; dashed = 3, dotted = 4", fontsize=9)
    ax.legend(fontsize=8, loc="upper right")
    ax.grid(alpha=0.25)
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def dump(path: Path, rows: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def f2(v, nd=2):
    return "n/a" if v is None else f"{v:.{nd}f}"


def run(folder: Path, rebuild: bool) -> int:
    t_start = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    order = ["code-own", "code-copy", "essay-own", "essay-copy"]
    recs = []
    for p in common.find_sidecars(folder):
        h = sc_.read_header(p)
        if h.get("script") or h.get("scenario") not in order:
            print(f"skipped {p.name}")
            continue
        if h.get("keyLogVersion") != 2:
            print(f"STOP: {p.name}: keyLogVersion is {h.get('keyLogVersion')}, not 2", file=sys.stderr)
            return 1
        print(f"loading {h['scenario']} ...", flush=True)
        recs.append(Rec(p, rebuild))
    recs.sort(key=lambda r: order.index(r.name))

    # Phase 0 facts that need the derived files
    p0 = []
    for r in recs:
        p0.append({"recording": r.name, "duration_s": round(r.duration, 2), "keyLogVersion": r.key_version, "presses": len(r.presses), "releases": len(r.releases),
                   "sidecar_lost_pct": round(100 * r.side_lost.mean(), 2), "masked_video_s": r.m_meta.get("video_s"), "raw_video_s": r.r_meta.get("video_s"),
                   "masked_not_found_pct": round(100 * (~r.m_found).mean(), 2), "raw_not_found_pct": round(100 * (~r.r_found).mean(), 2),
                   "rawgeom_not_found_pct": round(100 * (~r.g_found).mean(), 2), "calibration_in_header": bool(r.header.get("calibration")),
                   "pauses_gt_1s": len(r.pauses), "pauses_gt_1s_ending_in_input_key": sum(p["ends_input"] for p in r.pauses)})
    dump(OUT / "phase0_facts.csv", p0)
    lag_rows = [{"recording": r.name, "video": w, "best_lag_ms": round(v["best_ms"]), "r_at_best_lag": round(v["r"], 3), "applied_ms": round(v["applied_ms"])}
                for r in recs for w, v in r.lag.items()]
    dump(OUT / "lag.csv", lag_rows)

    grid, ev_rows, win_rows, results = [], [], [], {}
    for r in recs:
        for source in SOURCES:
            for k in KS:
                for shifted in (True, False):
                    res = analyse(r, source, k, shifted)
                    results[(r.name, source, k, shifted)] = res
                    base = {"recording": r.name, "source": source, "k": k, "time_shift": shifted}
                    row = {**base, "n_looks_gaze_only": len(res["looks"]), "n_cycles": len(res["cycles"]), "peak_per_60s_cycles": res["peak_cycles"],
                           "peak_per_60s_gaze_only": res["peak_gaze"], "away_share_pct_of_frames": round(100 * res["away_share"], 2)}
                    for th in THRESHOLDS:
                        for nm in ("cycles", "gaze"):
                            n, share = res[f"{nm}_{th}"]
                            row[f"thr{th}_{nm}_stretches"] = n
                            row[f"thr{th}_{nm}_share_flagged"] = None if share is None else round(share, 4)
                    grid.append(row)
                    cyc_keys = {(c["start"], c["end"]): c for c in res["cycles"]}
                    for lk in res["looks"]:
                        c = cyc_keys.get((lk["start"], lk["end"]))
                        ev_rows.append({**base, "look_start_s": round(lk["start"], 3), "look_end_s": round(lk["end"], 3), "is_cycle": c is not None,
                                        "pause_start_s": round(c["pause_start"], 3) if c else "", "pause_end_s": round(c["pause_end"], 3) if c else ""})
                    for s in res["segs"]:
                        win_rows.append({**base, "window_start_s": round(s["w0"], 2), "window_end_s": round(s["w1"], 2), "looks": s["looks"],
                                         "cycles": s["cycles"], "pauses_over_1s": s["pauses_gt1s"]})
    dump(OUT / "grid.csv", grid)
    dump(OUT / "looks_and_cycles.csv", ev_rows)
    dump(OUT / "windows_15s.csv", win_rows)

    # sensitivity: gap merge as in common.py (0.5 s), k = 3.0, shifted
    sens = []
    for r in recs:
        for source in SOURCES:
            res = analyse(r, source, 3.0, True, merge_gap=common.MERGE_GAP_S)
            sens.append({"recording": r.name, "source": source, "k": 3.0, "merge_gap_s": common.MERGE_GAP_S, "n_looks": len(res["looks"]), "n_cycles": len(res["cycles"]),
                         "peak60_cycles": res["peak_cycles"], "peak60_gaze_only": res["peak_gaze"],
                         "thr3_cycles_share": res["cycles_3"][1], "thr3_gaze_share": res["gaze_3"][1], "thr4_cycles_share": res["cycles_4"][1], "thr4_gaze_share": res["gaze_4"][1]})
    dump(OUT / "sensitivity_merge_gap.csv", sens)

    away = [{"recording": r.name, "source": s, "k": 3.0, "away_pct_of_frames": round(100 * results[(r.name, s, 3.0, True)]["away_share"], 2),
             "away_pct_of_found_frames": round(100 * results[(r.name, s, 3.0, True)]["away_share_found"], 2), "looks": len(results[(r.name, s, 3.0, True)]["looks"])}
            for r in recs for s in SOURCES]
    dump(OUT / "away_share_k3.csv", away)
    plots = []
    for r in recs:
        for s in SOURCES:
            pth = OUT / f"timeline_{r.name}_{s.replace(' ', '_')}_k3.0.png"
            plot_timeline(r, s, results[(r.name, s, 3.0, True)], pth)
            plots.append(pth)

    # summary markdown
    L = [f"# Gaze + typing pauses vs gaze alone (rough first measurements)\n", f"Gaze results are {TAG_SC}; keystroke-only results are {TAG_NC}.\n",
         "## Recordings (Phase 0)\n", "| recording | s | press/release | sidecar lost % | masked / raw not-found % | pauses >1 s (ending in input key) |", "|---|---|---|---|---|---|"]
    for p in p0:
        L.append(f"| {p['recording']} | {p['duration_s']} | {p['presses']}/{p['releases']} | {p['sidecar_lost_pct']} | {p['masked_not_found_pct']} / {p['raw_not_found_pct']} | "
                 f"{p['pauses_gt_1s']} ({p['pauses_gt_1s_ending_in_input_key']}) |")
    L += ["", "## Lag (ms to add to the video timestamps; applied only if |lag| > 100)\n", "| recording | video | best | r | applied |", "|---|---|---|---|---|"]
    L += [f"| {x['recording']} | {x['video']} | {x['best_lag_ms']} | {x['r_at_best_lag']} | {x['applied_ms']} |" for x in lag_rows]
    L += ["", f"## Share of frames 'away', k = 3.0 {TAG_SC}\n", "| recording | " + " | ".join(SOURCES) + " |", "|---|---|---|---|"]
    for r in recs:
        L.append(f"| {r.name} | " + " | ".join(f"{results[(r.name, s, 3.0, True)]['away_share'] * 100:.1f} %" for s in SOURCES) + " |")
    for shifted in (True, False):
        L += ["", f"## Main table, k = 3.0, time shift {'applied' if shifted else 'NOT applied'} {TAG_SC}\n",
              "peak = most events in any full 60 s window; share = share of session time inside flagged stretches at threshold 3 / 4 (events per 60 s)\n",
              "| recording | source | looks | cycles | peak gaze-only | peak cycles | thr3 gaze-only | thr3 cycles | thr4 gaze-only | thr4 cycles |", "|---|---|---|---|---|---|---|---|---|---|"]
        for r in recs:
            for s in SOURCES:
                x = results[(r.name, s, 3.0, shifted)]
                pc = lambda v: "n/a" if v is None else f"{100 * v:.0f} %"  # noqa: E731
                L.append(f"| {r.name} | {s} | {len(x['looks'])} | {len(x['cycles'])} | {x['peak_gaze']} | {x['peak_cycles']} | {pc(x['gaze_3'][1])} ({x['gaze_3'][0]}) | "
                         f"{pc(x['cycles_3'][1])} ({x['cycles_3'][0]}) | {pc(x['gaze_4'][1])} ({x['gaze_4'][0]}) | {pc(x['cycles_4'][1])} ({x['cycles_4'][0]}) |")
    L += ["", "Numbers in brackets = number of stretches. Full grid: grid.csv; events and times: looks_and_cycles.csv; 15 s windows: windows_15s.csv; "
          "sensitivity to joining runs closer than 0.5 s: sensitivity_merge_gap.csv.", "", "## Plots (numbers only)\n"] + [f"- {p.name}" for p in plots]
    (OUT / "summary.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"done in {time.time() - t_start:.0f} s; files in {OUT}")
    return 0


# ---------------------------------------------------------------------------------------------------------------
def selftest() -> int:
    ok = True

    def check(name: str, cond: bool) -> None:
        nonlocal ok
        print(("PASS " if cond else "FAIL ") + name)
        ok &= bool(cond)

    # looks: 30 fps, normal ~0, away burst of 0.3 s, a 0.1 s blip, and a lost-frame gap
    t = np.arange(0, 20, 1 / 30)
    rng = np.random.default_rng(0)
    v = rng.normal(0, 1, len(t))
    v[(t >= 5) & (t < 5.3)] = 30.0
    v[(t >= 9) & (t < 9.1)] = 30.0
    found = np.ones(len(t), bool)
    looks, away = detect_looks(t, {"a": v}, found, 3.0)
    check("one look >= 0.2 s found, 0.1 s blip dropped", len(looks) == 1 and 4.95 < looks[0]["start"] < 5.1)
    f2_ = found.copy()
    f2_[(t >= 5.1) & (t < 5.15)] = False
    looks2, _ = detect_looks(t, {"a": v}, f2_, 3.0)
    check("a frame without a face ends the run (0.3 s look split, both parts < 0.2 s)", len(looks2) == 0)
    # pauses
    pt = [0.0, 0.5, 2.0, 2.4, 5.0, 5.2]
    pc = ["char", "char", "char", "backspace", "space", "enter"]
    ps = pauses_of(pt, pc)
    check("pauses: gaps 0.5->2.0, 2.4->5.0 only; 1st ends in input, 2nd in space", [(p["start"], p["end"], p["ends_input"]) for p in ps] == [(0.5, 2.0, True), (2.4, 5.0, True)])
    ps2 = pauses_of([0.0, 3.0, 6.0], ["char", "backspace", "char"])
    check("pause ending with backspace is not an input pause", [p["ends_input"] for p in ps2] == [False, True])
    # cycles
    pauses = [{"start": 10.0, "end": 14.0, "ends_input": True}, {"start": 20.0, "end": 23.0, "ends_input": True}, {"start": 30.0, "end": 33.0, "ends_input": False}]
    lk = [{"start": 10.5, "end": 11.0},      # inside pause 1, pause ends 3 s after look end -> cycle
          {"start": 11.5, "end": 12.0},      # same pause again -> not allowed
          {"start": 19.9, "end": 20.15},     # overlap 0.15 s < 0.2 -> no
          {"start": 21.0, "end": 21.1},      # overlap 0.1 s -> no (too short a look is already out, but check overlap rule)
          {"start": 21.0, "end": 21.5},      # pause 2 ends 23.0 = 1.5 s after look end -> cycle
          {"start": 31.0, "end": 31.5},      # pause ends with non-input key -> no
          {"start": 1.0, "end": 2.0}]        # no pause there
    cy = find_cycles(lk, pauses)
    check("cycles: exactly looks at 10.5 and 21.0(0.5s)", [c["start"] for c in cy] == [10.5, 21.0] and cy[1]["end"] == 21.5)
    far = find_cycles([{"start": 10.2, "end": 10.5}], [{"start": 10.0, "end": 14.0, "ends_input": True}])
    check("pause ending 3.5 s after look end -> no cycle; exactly 3.0 s -> cycle",
          far == [] and len(find_cycles([{"start": 10.2, "end": 11.0}], [{"start": 10.0, "end": 14.0, "ends_input": True}])) == 1)
    # windows and stretches
    ev = [1.0, 2.0, 3.0, 40.0, 41.0, 100.0, 101.0, 102.0, 103.0]
    wc = window_counts(ev, 120.0)
    check("window positions: 0,5,...,60 (13) for a 120 s session", len(wc) == 13 and wc[0] == (0.0, 5) and wc[-1][0] == 60.0)
    check("no full window in a 59 s session", window_counts([1.0], 59.0) == [])
    sp = stretches(wc, 3)
    check("flagged windows 0-60 and 45-105 overlap in time -> one stretch 0-120", sp == [(0.0, 120.0)])
    wc2 = window_counts([1.0, 2.0, 3.0, 200.0, 201.0, 202.0], 300.0)
    check("two separate bursts -> two stretches", stretches(wc2, 3) == [(0.0, 60.0), (145.0, 260.0)])
    sp2 = stretches([(0.0, 3), (5.0, 3), (65.0, 3)], 3)
    check("overlapping merge, distant do not", sp2 == [(0.0, 65.0), (65.0, 125.0)])
    check("adjacent (touching, not overlapping) windows stay separate", stretches([(0.0, 3), (60.0, 3)], 3) == [(0.0, 60.0), (60.0, 120.0)])
    check("15 s windows: 40 s -> 0-15,15-30,30-40; 31 s -> last piece 1 s dropped", segments_15(40.0) == [(0.0, 15.0), (15.0, 30.0), (30.0, 40.0)] and segments_15(31.0) == [(0.0, 15.0), (15.0, 30.0)])
    print("SELFTEST " + ("PASSED" if ok else "FAILED"))
    return 0 if ok else 1


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 1:
        print("usage: python gaze_typing_cycles.py <folder> [--rebuild] | --selftest", file=sys.stderr)
        sys.exit(2)
    sys.exit(run(Path(args[0]), "--rebuild" in sys.argv))
