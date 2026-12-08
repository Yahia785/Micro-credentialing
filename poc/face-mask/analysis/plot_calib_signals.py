"""Signal plots of one calibration-lab recording. Plots only: no decisions, no images from the videos.

    python plot_calib_signals.py <recording folder>

Same sources, signals, sync fit and reader cache as calib_eval.py. Output: out/calib_plots/<recording>/.
"""
from __future__ import annotations

import json
import sys

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import check_calib_lab as lab  # noqa: E402
import scripted_common as sc_  # noqa: E402

GRID_NAMES = ("TL", "TC", "TR", "ML", "C", "MR", "BL", "BC", "BR")
OFF_NAMES = {"second_screen": "second screen", "phone_desk": "phone", "above": "above"}
TARGETS = (*GRID_NAMES, "KB", *OFF_NAMES.values())
COLORS = dict(zip(TARGETS, ("#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#bcbd22",
                            "#17becf", "#000000", "#003f8c", "#a00060", "#007a4d")))
METHOD_MARKERS = {"A": "o", "B": "s", "R": "^"}
SIGNAL_NAMES = {
    "sidecar": ("blendH", "blendV", "yaw", "pitch"),
    "raw": ("pupil left/right", "pupil up/down", "nose left/right", "nose up/down"),
    "masked": ("pupil left/right", "pupil up/down", "nose left/right", "nose up/down"),
}


def target_name(key) -> str:
    return GRID_NAMES[key - 1] if isinstance(key, int) else "KB" if key == "kbd" else OFF_NAMES[key]


def bands(segment: dict) -> list[dict]:
    """Shown items of one segment (last attempt only), times in ms on the sidecar clock."""
    out = []
    for i in segment["items"]:
        if i["end"] is None:
            continue
        stage = i["stage"]
        name = "compose" if stage == "compose" else target_name(
            i["pos"] if stage == "grid" else "kbd" if stage == "keyboard" else i["key"][2])
        out.append({"name": name, "start": i["start"], "end": i["end"], "first_key": i["first_key"]})
    return out


def openness(kind: str, video, sidecar, header: dict, n: int) -> np.ndarray | None:
    """Eye openness per video frame; not part of calib_eval's cache, so it has its own."""
    cache = sc_.OUT_DIR / "derived" / f"{sc_.session_id(sidecar)}.plot_open_{kind}.jsonl"
    stamp = {"bytes": video.stat().st_size, "mtime_ns": video.stat().st_mtime_ns}
    lines = cache.read_text(encoding="utf-8").splitlines() if cache.exists() else []
    if lines and json.loads(lines[0]) == stamp:
        values = json.loads(lines[1])
    else:
        print(f"reading eye openness from the {kind} video ...", flush=True)
        if kind == "raw":
            import raw_geometry
            frames = raw_geometry.analyze_video(video, 0.0, int(header.get("detectLongSide") or 640))
            values = [rec.get("openness") for _, _, rec in frames]
        else:
            mg = ce._module("masked_gaze", ce.ANALYZER / "masked_gaze.py")
            colors = mg.MaskColors.from_options(header.get("maskOptions"))
            values = [r.as_dict().get("openness") for _, r in mg.analyze_video(video, 0.0, colors)]
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(stamp) + "\n" + json.dumps(values) + "\n", encoding="utf-8")
    if len(values) != n or all(v is None for v in values):
        return None
    return np.array([np.nan if v is None else v for v in values], float)


def speed(t_ms: np.ndarray, xy: np.ndarray) -> np.ndarray:
    """Frame-to-frame distance per second (the I-VT velocity, Salvucci and Goldberg 2000); NaN next to missing frames."""
    out = np.full(len(t_ms), np.nan)
    dt = np.diff(t_ms) / 1000.0
    out[1:] = np.linalg.norm(np.diff(xy, axis=0), axis=1) / np.where(dt > 0, dt, np.nan)
    return out


def time_plot(path, title: str, source: str, data: dict, segment: dict) -> None:
    t0, t1 = segment["start"], segment["end"]
    sel = (data["t"] >= t0) & (data["t"] <= t1)
    x = (data["t"][sel] - t0) / 1000.0
    lines = data["lines"]                                   # [(label, n x 4 signals)]
    panels = [(name, [(label, sig[sel, c]) for label, sig in lines]) for c, name in enumerate(SIGNAL_NAMES[source])]
    if data["openness"] is not None:
        panels.append(("eye openness", [(lines[-1][0], data["openness"][sel])]))
    for name, cols in (("gaze speed (units/s)", (0, 1)), ("head speed (units/s)", (2, 3))):
        panels.append((name, [(label, speed(data["t"][sel], sig[sel][:, cols])) for label, sig in lines]))

    fig, axes = plt.subplots(len(panels), 1, figsize=(30, 2.1 * len(panels)), sharex=True)
    for ax, (name, series) in zip(axes, panels):
        for i, (label, y) in enumerate(series):
            raw = len(series) > 1 and i == 0
            ax.plot(x, y, lw=0.8 if raw else 1.1, color="#999999" if raw else "#000000", label=label)
        ax.set_ylabel(name, fontsize=9)
        for b in segment["bands"]:
            a, e = (b["start"] - t0) / 1000.0, (b["end"] - t0) / 1000.0
            ax.axvspan(a, e, color=COLORS.get(b["name"], "#777777"), alpha=0.10, lw=0)
            ax.axvline(a, color="#333333", lw=1.0)
            for after in (0.2, 0.5):
                ax.axvline(a + after, color="#555555", lw=0.6, ls="--")
            if segment["proto"] == "B" and b["first_key"] is not None:
                ax.axvline((b["first_key"] - t0) / 1000.0, color="#d62728", lw=1.2)
    for b in segment["bands"]:
        mid = ((b["start"] + b["end"]) / 2 - t0) / 1000.0
        axes[0].text(mid, 1.02, b["name"], transform=axes[0].get_xaxis_transform(), ha="center", va="bottom", fontsize=10)
    if len(lines) > 1:
        axes[0].legend(loc="upper right", fontsize=8)
    axes[-1].set_xlabel("seconds from segment start (black: target appears; dashed: +0.2 s, +0.5 s; red: first key)")
    axes[-1].set_xlim(0, (t1 - t0) / 1000.0)
    fig.suptitle(title)
    fig.tight_layout()
    fig.savefig(path, dpi=100)
    plt.close(fig)


def plane_axes(ax, source: str, cols: tuple) -> None:
    ax.set_xlabel(SIGNAL_NAMES[source][cols[0]])
    ax.set_ylabel(SIGNAL_NAMES[source][cols[1]])
    ax.invert_yaxis()                                       # larger = lower, as on screen
    ax.grid(alpha=0.3)


def scatter_plot(path, title: str, source: str, data: dict, segment: dict, cols: tuple) -> None:
    t, sig = data["t"], data["lines"][-1][1]
    whole = (t >= segment["start"]) & (t <= segment["end"])
    in_band = np.zeros(len(t), bool)
    groups = []
    for b in segment["bands"]:
        if b["name"] in COLORS:
            m = (t >= b["start"]) & (t <= b["end"])
            in_band |= m
            groups.append((b["name"], m))
    fig, ax = plt.subplots(figsize=(10, 8))
    rest = whole & ~in_band
    ax.scatter(sig[rest, cols[0]], sig[rest, cols[1]], s=8, color="#bbbbbb", label="between targets")
    for name, m in sorted(groups, key=lambda g: TARGETS.index(g[0])):
        ax.scatter(sig[m, cols[0]], sig[m, cols[1]], s=9, color=COLORS[name], alpha=0.7, label=name)
    plane_axes(ax, source, cols)
    ax.legend(loc="center left", bbox_to_anchor=(1.01, 0.5), fontsize=8)
    ax.set_title(title)
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def median_plot(path, source: str, src: dict, windows: list[dict]) -> None:
    """Window medians exactly as calib_eval computes them, including windows it would call unusable."""
    stats = [ce.window_stats(w, src) for w in windows]
    fig, axes = plt.subplots(1, 2, figsize=(16, 8))
    for ax, (plane, cols) in zip(axes, ce.PLANES.items()):
        for s in stats:
            w, med = s["window"], s["median"]
            if not np.isfinite(med[cols[0]]):
                continue
            name = target_name(w["key"])
            ax.plot(med[cols[0]], med[cols[1]], METHOD_MARKERS[w["proto"]], color=COLORS[name], ms=8)
            ax.annotate(f"{w['proto']} {name}", med[list(cols)], textcoords="offset points", xytext=(5, 4), fontsize=8,
                        color=COLORS[name])
        plane_axes(ax, source, cols)
        ax.set_title("eyes plane" if plane == "gaze" else "head plane")
    fig.suptitle(f"{source}: per-target medians (A circles, B squares, R triangles; B grid = reading window)")
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def load_sources(sidecar, records: list[dict]) -> dict:
    header = records[0]
    frames = [r for r in records if r.get("type") == "frame"]
    side = ce.sidecar_source(records)
    unsmoothed = ce.as_source(side["t"], side["face"], [[r.get(k) for k in ("blendHRaw", "blendVRaw", "yawRaw", "pitchRaw")]
                                                        for r in frames])
    open_side = [r.get("openness") for r in frames]
    sources = {"sidecar": {**side, "lines": [("unsmoothed", unsmoothed["sig"]), ("smoothed", side["sig"])],
                           "openness": None if all(v is None for v in open_side) else np.array(open_side, float)}}
    sync = ce._module("sync_square", ce.ANALYZER / "sync_square.py")
    for kind in ("raw", "masked"):
        video = sc_.sibling_files(sidecar)[kind]
        try:
            fit = sync.align(video, sidecar)
        except (sync.SyncError, OSError) as e:
            raise ce.EvalError(f"sync fit failed for {video.name}: {e}") from e
        src = ce.video_source(kind, video, sidecar, header, fit, False)
        sources[kind] = {**src, "lines": [(kind, src["sig"])],
                         "openness": openness(kind, video, sidecar, header, len(src["t"]))}
    return sources


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python plot_calib_signals.py <recording folder>", file=sys.stderr)
        return 2
    try:
        sidecar, records = ce.find_recording(argv[1])
        sources = load_sources(sidecar, records)
    except ce.EvalError as e:
        print(f"PLOT FAILED: {e}", file=sys.stderr)
        return 1
    order = records[0]["order"]
    segs, _ = lab.parse(records, order)
    windows = ce.windows_from_records(records, order)
    out = sc_.OUT_DIR / "calib_plots" / sc_.session_id(sidecar)
    out.mkdir(parents=True, exist_ok=True)
    for source, data in sources.items():
        for proto, seg in segs.items():
            if seg["end"] is None:
                continue
            segment = {"proto": proto, "start": seg["start"], "end": seg["end"], "bands": bands(seg)}
            time_plot(out / f"{source}_{proto}_time.png", f"{source}, segment {proto}", source, data, segment)
            for plane, name in (("gaze", "eyes"), ("head", "head")):
                scatter_plot(out / f"{source}_{proto}_{name}.png", f"{source}, segment {proto}, {name} plane", source,
                             data, segment, ce.PLANES[plane])
        median_plot(out / f"{source}_medians.png", source, data, windows)
        print(f"{source}: eye openness {'available' if data['openness'] is not None else 'not available'}")
    print(f"{len(list(out.glob('*.png')))} plots in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
