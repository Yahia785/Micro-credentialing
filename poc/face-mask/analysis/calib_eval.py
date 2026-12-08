"""Compare calibration methods A (dots) and B (typed lines) against the reference segment R of one recording.

    python calib_eval.py <recording folder> [--rebuild]

Reads the sidecar, the raw video and the masked video; videos are aligned with their own sync-square fit. Writes CSV
files and signal plots to out/calib_eval/<recording>/, and per-frame reader numbers to out/derived/. No images.
"""
from __future__ import annotations

import csv
import importlib.util
import json
import sys
import time
from pathlib import Path

import numpy as np

import check_calib_lab as lab
import scripted_common as sc_

SOURCES = ("sidecar", "raw", "masked")
SIGNALS = ("gaze_x", "gaze_y", "head_x", "head_y")          # x = left/right, y = up/down
SOURCE_FIELDS = {
    "sidecar": ("blendH", "blendV", "yaw", "pitch"),
    "raw": ("plain_pupil_h", "plain_pupil_v", "nose_h", "nose_v"),
    "masked": ("pupil_h", "pupil_v", "nose_h", "nose_v"),
}
PLANES = {"gaze": (0, 1), "head": (2, 3)}
METHODS = ("A", "B")
MARGINS = (0.0, 0.1, 0.2, 0.3, 0.5)
POSITIONS = tuple(range(1, 10))
LEFT, RIGHT, TOP, BOTTOM = (1, 4, 7), (3, 6, 9), (1, 2, 3), (7, 8, 9)
SETTLE_MS = 500.0
READ_SETTLE_MS = 200.0
MIN_READ_MS = 300.0
MIN_FRAMES = 5
MAD_K = 3.0
MAX_MAD_RATIO = 3.0         # window MAD / the person's normal MAD
FAIL_UNUSABLE = 3
OFF_TARGETS = lab.OFFSCREEN


class EvalError(RuntimeError):
    pass


# ---- windows ----------------------------------------------------------------------------------------------------

def windows_from_records(records: list[dict], order: str) -> list[dict]:
    """One window per calibration item (compose is not used). `key` = position 1..9, "kbd" or an off-screen target."""
    segs, _ = lab.parse(records, order)
    found = {}
    for proto, seg in segs.items():
        for i in seg["items"]:
            stage = i["stage"]
            if stage == "compose":
                continue
            key = i["pos"] if stage == "grid" else "kbd" if stage == "keyboard" else i["key"][2]
            w = {"proto": proto, "key": key, "stage": stage, "t0": None, "t1": None, "closed": True, "reason": ""}
            if proto == "B" and stage == "grid":
                w["closed"] = False                      # frames from first_key on are never used
                if i["first_key"] is None:
                    w["reason"] = "no first_key"
                else:
                    w["t0"], w["t1"] = i["start"] + READ_SETTLE_MS, i["first_key"]
                    if w["t1"] - w["t0"] < MIN_READ_MS:
                        w["reason"] = "reading window too short"
            elif i["end"] is None:
                w["reason"] = "stage has no end"
            else:
                w["t0"], w["t1"] = i["start"] + SETTLE_MS, i["end"]
            found[(proto, key)] = w
    out = []
    for proto in order:
        keys = [*POSITIONS, "kbd", *(OFF_TARGETS if proto == "R" else ())]
        for key in keys:
            stage = "grid" if isinstance(key, int) else "keyboard" if key == "kbd" else "offscreen"
            out.append(found.get((proto, key)) or {"proto": proto, "key": key, "stage": stage, "t0": None, "t1": None,
                                                   "closed": True, "reason": "stage missing"})
    return out


def frame_mask(w: dict, t: np.ndarray) -> np.ndarray:
    if w["t0"] is None:
        return np.zeros(len(t), bool)
    return (t >= w["t0"]) & ((t <= w["t1"]) if w["closed"] else (t < w["t1"]))


# ---- robust statistics --------------------------------------------------------------------------------------------

def mad(values: np.ndarray) -> np.ndarray:
    return np.median(np.abs(values - np.median(values, axis=0)), axis=0)


def filter_plane(xy: np.ndarray) -> np.ndarray:
    """Keep mask after two passes of dropping frames more than 3 MADs from the median in either signal."""
    keep = np.ones(len(xy), bool)
    for _ in range(2):
        if not keep.any():
            break
        v = xy[keep]
        dev = np.abs(xy - np.median(v, axis=0))
        spread = mad(v)
        # over half the values identical gives MAD 0: use the mean absolute deviation then
        spread = np.where(spread > 0, spread, np.mean(np.abs(v - np.median(v, axis=0)), axis=0))
        keep &= np.all(dev <= MAD_K * spread + 1e-12, axis=1)
    return keep


def window_stats(w: dict, src: dict) -> dict:
    inside = frame_mask(w, src["t"])
    face = inside & src["face"]
    s = {"window": w, "n_frames": int(inside.sum()), "n_face": int(face.sum()),
         "median": np.full(4, np.nan), "mad": np.full(4, np.nan), "used": {}, "dropped": {}}
    for plane, cols in PLANES.items():
        xy = src["sig"][face][:, cols]
        xy = xy[np.all(np.isfinite(xy), axis=1)]
        kept = xy[filter_plane(xy)]
        s["used"][plane], s["dropped"][plane] = len(kept), len(xy) - len(kept)
        if len(kept):
            s["median"][list(cols)] = np.median(kept, axis=0)
            s["mad"][list(cols)] = mad(kept)
    return s


def reference_span(stats: dict) -> np.ndarray:
    """Signed: right column minus left column for x signals, bottom row minus top row for y signals."""
    def level(positions, col):
        v = [stats[("R", p)]["median"][col] for p in positions
             if min(stats[("R", p)]["used"].values()) >= MIN_FRAMES]
        if not v:
            raise EvalError(f"no usable R dots at positions {positions}: the reference span cannot be computed")
        return float(np.median(v))

    span = np.array([level(RIGHT, c) - level(LEFT, c) if c % 2 == 0 else level(BOTTOM, c) - level(TOP, c) for c in range(4)])
    if np.any(np.abs(span) < 1e-9):
        raise EvalError("a reference span is zero: " + ", ".join(n for n, v in zip(SIGNALS, span) if abs(v) < 1e-9))
    return span


def normal_spread(stats: dict) -> np.ndarray:
    """Per signal: median of the window MADs over R's dot windows."""
    mads = [stats[("R", p)]["mad"] for p in POSITIONS if min(stats[("R", p)]["used"].values()) >= MIN_FRAMES]
    if not mads:
        raise EvalError("no R dot window has enough frames: the normal spread cannot be computed")
    normal = np.median(mads, axis=0)
    if np.any(normal <= 0):
        raise EvalError("normal spread is zero: " + ", ".join(n for n, v in zip(SIGNALS, normal) if v <= 0))
    return normal


def judge(s: dict, normal_mad: np.ndarray) -> str:
    """'' if usable, else the reason."""
    if s["window"]["reason"]:
        return s["window"]["reason"]
    if min(s["used"].values()) < MIN_FRAMES:
        return f"fewer than {MIN_FRAMES} frames with a face ({min(s['used'].values())})"
    bad = [f"{n} MAD {v:.1f}x normal" for n, v in zip(SIGNALS, s["mad"] / normal_mad) if v > MAX_MAD_RATIO]
    return "; ".join(bad)


# ---- score 1 -------------------------------------------------------------------------------------------------------

def position_error(m: dict, r: dict, span: np.ndarray) -> dict:
    e = (m["median"] - r["median"]) / span
    return {**dict(zip(SIGNALS, e)), **{plane: float(np.hypot(*e[list(cols)])) for plane, cols in PLANES.items()}}


# ---- score 2 -------------------------------------------------------------------------------------------------------

def convex_hull(points: np.ndarray) -> np.ndarray:
    pts = sorted(set(map(tuple, points.tolist())))
    if len(pts) <= 2:
        return np.array(pts, float).reshape(-1, 2)

    def half(seq):
        out: list = []
        for p in seq:
            while len(out) >= 2 and ((out[-1][0] - out[-2][0]) * (p[1] - out[-2][1])
                                     - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0])) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]

    return np.array(half(pts) + half(pts[::-1]), float)


def in_grown_hull(points: np.ndarray, hull: np.ndarray, margin: float) -> np.ndarray:
    """Inside the (counter-clockwise) hull, or within `margin` of its outline."""
    if len(hull) == 0:
        return np.zeros(len(points), bool)
    inside = np.full(len(points), len(hull) >= 3)
    dist = np.full(len(points), np.inf)
    for a, b in zip(hull, np.roll(hull, -1, axis=0)):
        d, rel = b - a, points - a
        inside &= d[0] * rel[:, 1] - d[1] * rel[:, 0] >= 0
        along = np.clip(rel @ d / max(float(d @ d), 1e-18), 0, 1)
        dist = np.minimum(dist, np.linalg.norm(rel - along[:, None] * d, axis=1))
    return inside | (dist <= margin + 1e-9)


def label_frames(sig: np.ndarray, hulls: dict, kbd: dict | None, span: np.ndarray, margin: float) -> np.ndarray:
    """hulls are in span-normalised units; kbd is the method's keyboard window statistics."""
    norm = sig / span
    screen = np.ones(len(sig), bool)
    for plane, cols in PLANES.items():
        screen &= in_grown_hull(norm[:, cols], hulls[plane], margin)
    keyboard = np.zeros(len(sig), bool)
    if kbd is not None and np.all(np.isfinite(kbd["median"])):
        keyboard = np.all(np.abs(sig - kbd["median"]) <= MAD_K * kbd["mad"] + 1e-12, axis=1)
    return np.where(screen, "screen", np.where(keyboard, "keyboard", "off"))


def expected_label(w: dict) -> str:
    return {"grid": "screen", "keyboard": "keyboard", "offscreen": "off"}[w["stage"]]


# ---- one source ------------------------------------------------------------------------------------------------------

def evaluate(windows: list[dict], src: dict) -> dict:
    stats = {(w["proto"], w["key"]): window_stats(w, src) for w in windows}
    span = reference_span(stats)
    normal_mad = normal_spread(stats)
    for s in stats.values():
        s["ratio"] = s["mad"] / normal_mad
        s["reason"] = judge(s, normal_mad)
    unusable = {m: [p for p in POSITIONS if stats[(m, p)]["reason"]] for m in (*METHODS, "R")}
    failed = {m: len(unusable[m]) >= FAIL_UNUSABLE for m in unusable}

    errors, summary, labels, shares = [], {}, [], {}
    for m in METHODS:
        for key in (*POSITIONS, "kbd"):
            own, ref = stats[(m, key)], stats[("R", key)]
            note = "; ".join(x for x in (own["reason"] and f"{m}: {own['reason']}", ref["reason"] and f"R: {ref['reason']}") if x)
            errors.append({"method": m, "key": key, **position_error(own, ref, span), "usable": not note, "note": note})
        mine = [e for e in errors if e["method"] == m]
        grid = [e for e in mine if e["key"] != "kbd" and e["usable"]]
        kbd_err = mine[-1]
        summary[m] = {"n_positions": len(grid)}
        for plane in PLANES:
            v = [e[plane] for e in grid]
            summary[m][plane] = {"mean": float(np.mean(v)) if v else float("nan"), "max": max(v) if v else float("nan"),
                                 "kbd": kbd_err[plane], "kbd_usable": kbd_err["usable"]}
        for name in SIGNALS:                     # per axis: size of the error, whatever its direction
            v = [abs(e[name]) for e in grid]
            summary[m][name] = {"mean": float(np.mean(v)) if v else float("nan"), "max": max(v) if v else float("nan"),
                                "kbd": abs(kbd_err[name])}

        points = np.array([stats[(m, p)]["median"] for p in POSITIONS if not stats[(m, p)]["reason"]]).reshape(-1, 4) / span
        hulls = {plane: convex_hull(points[:, cols]) for plane, cols in PLANES.items()}
        for margin in MARGINS:
            pooled = {k: [0, 0] for k in ("screen", "keyboard", "off")}
            for w in (w for w in windows if w["proto"] == "R"):
                face = frame_mask(w, src["t"]) & src["face"] & np.all(np.isfinite(src["sig"]), axis=1)
                lab_ = label_frames(src["sig"][face], hulls, stats[(m, "kbd")], span, margin)
                exp, n = expected_label(w), len(lab_)
                hit = int((lab_ == exp).sum())
                pooled[exp][0] += hit
                pooled[exp][1] += n
                names, counts = np.unique(lab_, return_counts=True)
                labels.append({"method": m, "margin": margin, "key": w["key"], "expected": exp,
                               "n_frames": int(frame_mask(w, src["t"]).sum()), "n_scored": n,
                               "share_correct": hit / n if n else float("nan"),
                               "majority": str(names[np.argmax(counts)]) if n else "-"})
            shares[(m, margin)] = {k: (h / n if n else float("nan")) for k, (h, n) in pooled.items()}
    return {"stats": stats, "span": span, "normal_mad": normal_mad, "unusable": unusable, "failed": failed, "errors": errors,
            "summary": summary, "labels": labels, "shares": shares}


# ---- loading -------------------------------------------------------------------------------------------------------

def _module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod                      # needed by dataclasses
    spec.loader.exec_module(mod)
    return mod


ANALYZER = Path(__file__).resolve().parent.parent / "server" / "analyzer"


def find_recording(folder: str | Path) -> tuple[Path, list[dict]]:
    found = []
    for p in sorted(Path(folder).glob("sidecar-*.jsonl")):
        records = lab.load(p)
        if records and records[0].get("mode") == "calibration-lab":
            found.append((p, records))
    if len(found) != 1:
        raise EvalError(f"expected exactly one calibration-lab sidecar in {folder}, found {len(found)}")
    header = found[0][1][0]
    if header.get("order") not in ("ABR", "BAR"):
        raise EvalError(f"order is {header.get('order')!r}: only ABR or BAR recordings can be compared")
    if header.get("protocolVersion") not in (1, 2):
        raise EvalError(f"unknown protocol version {header.get('protocolVersion')!r}")
    return found[0]


def as_source(t_ms: list, face: list, rows: list) -> dict:
    sig = np.array([[np.nan if v is None else v for v in r] for r in rows], float).reshape(-1, 4)
    return {"t": np.array(t_ms, float), "face": np.array(face, bool), "sig": sig}


def sidecar_source(records: list[dict]) -> dict:
    f = [r for r in records if r.get("type") == "frame"]
    return as_source([r["t"] for r in f], [not r["lost"] for r in f], [[r.get(k) for k in SOURCE_FIELDS["sidecar"]] for r in f])


def read_video(kind: str, video: Path, header: dict):
    """Yield (video_ms, face, signals) per frame."""
    fields = SOURCE_FIELDS[kind]
    if kind == "raw":
        import raw_geometry
        for t, found, rec in raw_geometry.analyze_video(video, 0.0, int(header.get("detectLongSide") or 640)):
            yield t * 1000.0, found, [rec.get(k) for k in fields]
    else:
        mg = _module("masked_gaze", ANALYZER / "masked_gaze.py")
        for t, r in mg.analyze_video(video, 0.0, mg.MaskColors.from_options(header.get("maskOptions"))):
            d = r.as_dict()
            yield t * 1000.0, r.found, [d.get(k) for k in fields]


def video_source(kind: str, video: Path, sidecar: Path, header: dict, fit, rebuild: bool) -> dict:
    """Reader output is cached on the video clock; the sync fit is applied on load."""
    cache = sc_.OUT_DIR / "derived" / f"{sc_.session_id(sidecar)}.calib_{kind}.jsonl"
    stamp = {"bytes": video.stat().st_size, "mtime_ns": video.stat().st_mtime_ns, "fields": list(SOURCE_FIELDS[kind])}
    lines = cache.read_text(encoding="utf-8").splitlines() if cache.exists() and not rebuild else []
    if lines and json.loads(lines[0]) == stamp:
        rows = [json.loads(x) for x in lines[1:]]
    else:
        print(f"reading the {kind} video ...", flush=True)
        rows = [[round(t, 3), bool(face), [None if v is None else round(float(v), 5) for v in sig]]
                for t, face, sig in read_video(kind, video, header)]
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text("".join(json.dumps(x) + "\n" for x in [stamp, *rows]), encoding="utf-8")
    return as_source([fit.to_log_ms(r[0]) for r in rows], [r[1] for r in rows], [r[2] for r in rows])


# ---- output ----------------------------------------------------------------------------------------------------------

def _num(v):
    if isinstance(v, (float, np.floating)):
        return "" if np.isnan(v) else round(float(v), 5)
    return v


def write_csv(path: Path, rows: list[dict], columns: list[str]) -> None:
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=columns)
        w.writeheader()
        w.writerows({k: _num(r.get(k)) for k in columns} for r in rows)


def write_tables(out: Path, results: dict) -> None:
    points, errors, labels, quality, summary, spans = [], [], [], [], [], []
    for source, res in results.items():
        spans += [{"source": source, "signal": n, "field": f, "span": sp, "normal_mad": nm, "span_over_normal_mad": abs(sp) / nm}
                  for n, f, sp, nm in zip(SIGNALS, SOURCE_FIELDS[source], res["span"], res["normal_mad"])]
        for (proto, key), s in res["stats"].items():
            w = s["window"]
            row = {"source": source, "proto": proto, "window": key, "start_ms": w["t0"], "end_ms": w["t1"],
                   "n_frames": s["n_frames"], "n_face": s["n_face"], "usable": not s["reason"], "reason": s["reason"]}
            for plane in PLANES:
                row[f"{plane}_used"], row[f"{plane}_dropped"] = s["used"][plane], s["dropped"][plane]
            for i, n in enumerate(SIGNALS):
                row[f"{n}_median"], row[f"{n}_mad"], row[f"{n}_ratio"] = s["median"][i], s["mad"][i], s["ratio"][i]
            points.append(row)
            if s["reason"]:
                quality.append({"source": source, "proto": proto, "window": key, "problem": s["reason"]})
        for m, bad in res["failed"].items():
            if bad:
                quality.append({"source": source, "proto": m, "window": "calibration",
                                "problem": f"FAILED: unusable positions {res['unusable'][m]}"})
        errors += [{"source": source, "window": e["key"], "failed": res["failed"][e["method"]], **e} for e in res["errors"]]
        labels += [{"source": source, "window": r["key"], "failed": res["failed"][r["method"]], **r} for r in res["labels"]]
        for (m, margin), share in res["shares"].items():
            s = res["summary"][m]
            row = {"source": source, "method": m, "margin": margin, "failed": res["failed"][m],
                   "unusable_positions": " ".join(map(str, res["unusable"][m])),
                   "reference_unusable_positions": " ".join(map(str, res["unusable"]["R"])),
                   "positions_scored": s["n_positions"], **{f"share_{k}": v for k, v in share.items()}}
            for plane in PLANES:
                row[f"{plane}_mean"], row[f"{plane}_max"], row[f"{plane}_kbd"] = (s[plane][k] for k in ("mean", "max", "kbd"))
                row[f"{plane}_kbd_usable"] = s[plane]["kbd_usable"]
            for n, sp, nm in zip(SIGNALS, res["span"], res["normal_mad"]):
                row.update({f"{n}_{k}": s[n][k] for k in ("mean", "max", "kbd")})
                row[f"span_{n}"], row[f"normal_mad_{n}"] = sp, nm
            summary.append(row)
    out.mkdir(parents=True, exist_ok=True)
    stat_cols = [f"{n}_{k}" for n in SIGNALS for k in ("median", "mad", "ratio")]
    write_csv(out / "points.csv", points, ["source", "proto", "window", "start_ms", "end_ms", "n_frames", "n_face",
                                           "gaze_used", "gaze_dropped", "head_used", "head_dropped", *stat_cols, "usable", "reason"])
    write_csv(out / "errors.csv", errors, ["source", "method", "window", *SIGNALS, "gaze", "head", "usable", "failed", "note"])
    write_csv(out / "labels.csv", labels, ["source", "method", "margin", "window", "expected", "n_frames", "n_scored",
                                           "share_correct", "majority", "failed"])
    write_csv(out / "quality.csv", quality, ["source", "proto", "window", "problem"])
    write_csv(out / "summary.csv", summary, list(summary[0]))
    write_csv(out / "spans.csv", spans, list(spans[0]))


def plot(out: Path, source: str, res: dict) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    style = {"A": ("#0072B2", "o"), "B": ("#D55E00", "s"), "R": ("#000000", "^")}
    fig, axes = plt.subplots(1, 2, figsize=(13, 6))
    for ax, (plane, (cx, cy)) in zip(axes, PLANES.items()):
        for (proto, key), s in res["stats"].items():
            x, y = s["median"][cx], s["median"][cy]
            if not np.isfinite(x):
                continue
            color, marker = style[proto]
            if s["window"]["stage"] == "offscreen":
                ax.plot(x, y, "X", color="#CC79A7", ms=10)
                text = key
            else:
                ax.plot(x, y, marker, color=color, mfc="none" if s["reason"] else color, ms=7)
                text = f"{proto}{'K' if key == 'kbd' else key}"
            ax.annotate(text, (x, y), textcoords="offset points", xytext=(5, 4), fontsize=8, color=color)
        ax.set_title(f"{plane} plane")
        ax.set_xlabel(f"{SOURCE_FIELDS[source][cx]} (left/right)")
        ax.set_ylabel(f"{SOURCE_FIELDS[source][cy]} (up/down)")
        ax.invert_yaxis()
        ax.grid(alpha=0.3)
    failed = [m for m, bad in res["failed"].items() if bad]
    fig.suptitle(f"{source}: A circles, B squares, R triangles; hollow = unusable; K = keyboard"
                 + (f"; FAILED: {', '.join(failed)}" if failed else ""))
    fig.tight_layout()
    fig.savefig(out / f"{source}.png", dpi=120)
    plt.close(fig)


def print_summary(results: dict) -> None:
    for source, res in results.items():
        print(f"\n{source}")
        for plane in PLANES:
            means = {}
            for m in METHODS:
                s = res["summary"][m][plane]
                means[m] = s["mean"]
                kbd = f"{s['kbd']:.2f}" + ("" if s["kbd_usable"] else " (unusable window)")
                print(f"  {plane} {m}: mean {s['mean']:.2f}, max {s['max']:.2f} over {res['summary'][m]['n_positions']} positions, "
                      f"keyboard {kbd}{'  [FAILED calibration]' if res['failed'][m] else ''}")
            best = "no comparison" if any(np.isnan(v) for v in means.values()) else \
                "equal" if means["A"] == means["B"] else min(means, key=means.get)
            print(f"  {plane} lower mean error: {best}")
            for name, axis in zip((SIGNALS[c] for c in PLANES[plane]), ("left/right", "up/down")):
                print(f"    {axis}: " + "; ".join(
                    f"{m} mean {res['summary'][m][name]['mean']:.2f}, max {res['summary'][m][name]['max']:.2f}, "
                    f"keyboard {res['summary'][m][name]['kbd']:.2f}" for m in METHODS))
        print("  reference span / normal MAD: " + ", ".join(
            f"{f} {sp:.3g}/{nm:.3g} = {abs(sp) / nm:.1f}"
            for f, sp, nm in zip(SOURCE_FIELDS[source], res["span"], res["normal_mad"])))
        print("  unusable positions: " + ", ".join(f"{m} {res['unusable'][m] or 'none'}" for m in (*METHODS, "R")))
        failed = [m for m, bad in res["failed"].items() if bad]
        print(f"  failed calibration: {', '.join(failed) or 'none'}")
        for m in METHODS:
            sh = res["shares"][(m, 0.2)]
            print(f"  labels at m=0.2, {m}: " + ", ".join(f"{k} {v:.0%}" if np.isfinite(v) else f"{k} -" for k, v in sh.items())
                  + ("  [FAILED calibration]" if res["failed"][m] else ""))


def run(folder: str, rebuild: bool = False) -> Path:
    sidecar, records = find_recording(folder)
    header = records[0]
    sync = _module("sync_square", ANALYZER / "sync_square.py")
    videos = {k: sc_.sibling_files(sidecar)[k] for k in ("raw", "masked")}
    fits = {}
    for kind, video in videos.items():
        if not video.exists():
            raise EvalError(f"missing video {video.name}")
        try:
            fits[kind] = sync.align(video, sidecar)
        except (sync.SyncError, OSError) as e:
            raise EvalError(f"sync fit failed for {video.name}: {e}") from e
        f = fits[kind]
        print(f"{kind} sync: a {f.a_ms:.0f} ms, b {f.b:.5f}, residual max {f.residual_max_ms:.0f} ms, "
              f"{f.n_matched}/{f.n_logged} flashes")
    windows = windows_from_records(records, header["order"])
    sources = {"sidecar": sidecar_source(records)}
    for kind, video in videos.items():
        sources[kind] = video_source(kind, video, sidecar, header, fits[kind], rebuild)
    results = {name: evaluate(windows, sources[name]) for name in SOURCES}
    out = sc_.OUT_DIR / "calib_eval" / sc_.session_id(sidecar)
    write_tables(out, results)
    for name, res in results.items():
        plot(out, name, res)
    print_summary(results)
    return out


def main(argv: list[str]) -> int:
    args = [a for a in argv[1:] if a != "--rebuild"]
    if len(args) != 1:
        print("usage: python calib_eval.py <recording folder> [--rebuild]", file=sys.stderr)
        return 2
    t0 = time.time()
    try:
        out = run(args[0], "--rebuild" in argv)
    except EvalError as e:
        print(f"CALIB EVAL FAILED: {e}", file=sys.stderr)
        return 1
    print(f"\nwritten to {out}  ({time.time() - t0:.0f} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
