"""Does the cartoon drawing push the pupil to the centre? Check of one calibration-lab recording. Numbers only.

    python check_mask_clamp.py <recording folder>

Raw video: the client's drawing rule recomputed per frame and eye, from UNSMOOTHED iris offsets (the client draws
smoothed ones). Masked video: what the drawn eyes show. Output: out/mask_clamp/<recording>/.
"""
from __future__ import annotations

import math
import sys

import cv2
import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import check_calib_lab as lab  # noqa: E402
import plot_calib_signals as pcs  # noqa: E402
import raw_geometry as rg  # noqa: E402
import scripted_common as sc_  # noqa: E402

SIDES = ("image_left", "image_right")
RAW_FIELDS = ("width", "height", "rx", "ry", "at_floor", "iris_r", "req_a", "req_b", "k", "clamped", "reset", "drawn_a", "drawn_b")
MASKED_FIELDS = ("pupil_r", "edge_dist", "touching", "touching_1px")
ROWS = ("A grid", "B grid", "R grid top", "R grid middle", "R grid bottom", "A keyboard", "B keyboard", "R keyboard",
        "R phone", "R second screen", "R above")
COLUMNS = ("row", "frames", "masked_frames", "pct_ry_floor", "pct_clamped", "pct_reset", "med_requested_v", "med_drawn_v",
           "pct_touching", "pct_touching_1px", "med_openness")
EDGE_ANGLES = np.linspace(0, 2 * math.pi, 1440, endpoint=False)


# ---- the client's drawing rule ---------------------------------------------------------------------------------------

def placement(a: float, b: float, rx: float, ry: float, r: float) -> dict:
    """pupilPlacement (math.ts) with its intermediate results; k is None when the pupil is reset."""
    A, B = max(rx - r, 0.0), max(ry - r, 0.0)
    if A == 0 or B == 0:
        return {"k": None, "clamped": False, "reset": True, "drawn_a": 0.0, "drawn_b": 0.0}
    k = (a / A) ** 2 + (b / B) ** 2
    s = 1 / math.sqrt(k) if k > 1 else 1.0
    return {"k": k, "clamped": k > 1, "reset": False, "drawn_a": a * s, "drawn_b": b * s}


def draw_rule(lm, eye: dict, W: float, H: float) -> dict:
    g = rg.eye_geometry(lm, eye, W, H)
    lid = math.hypot((lm[eye["bottom"]].x - lm[eye["top"]].x) * W, (lm[eye["bottom"]].y - lm[eye["top"]].y) * H)
    a, b = g["off_x"] * g["width"], g["off_y"] * g["height"]
    # mask.ts also has ry >= 0.3 rx, which never binds: height >= 0.3 width already gives 0.75 height > 0.3 rx
    return {**g, "at_floor": lid <= rg.EYE_MIN_HEIGHT_RATIO * g["width"], "iris_r": g["irisR"], "req_a": a, "req_b": b,
            **placement(a, b, g["rx"], g["ry"], g["irisR"])}


class ClampGeometry:
    """Per-frame hook for raw_geometry.analyze_video."""

    def reset(self) -> None:
        pass

    def frame(self, lm, W: float, H: float, t_ms: float) -> dict:
        return {"eyes": [draw_rule(lm, e, W, H) for e in rg.EYES]}


# ---- the drawn eyes in the masked video ------------------------------------------------------------------------------

def edge_distance(x: float, y: float, a: float, b: float) -> float:
    """Distance from a point (ellipse axes) to the ellipse outline; negative outside."""
    d = float(np.min(np.hypot(a * np.cos(EDGE_ANGLES) - x, b * np.sin(EDGE_ANGLES) - y)))
    return d if (x / a) ** 2 + (y / b) ** 2 <= 1 else -d


def measure_pupil(frame: np.ndarray, eye: dict, outline: np.ndarray, mg) -> dict | None:
    """Radius = half the dark disc's extent ALONG the eye, which the flat eye outline hardly clips."""
    if eye["pupil"] is None:
        return None
    (cx, cy), a, b, u = eye["c"], eye["a"], eye["b"], np.array(eye["u"])
    reach = int(a) + 2
    x0, y0 = max(0, int(cx) - reach), max(0, int(cy) - reach)
    roi = frame[y0:int(cy) + reach + 1, x0:int(cx) + reach + 1]
    mx, mn = roi.max(axis=2).astype(np.int16), roi.min(axis=2).astype(np.int16)
    outl = cv2.inRange(roi, np.clip(outline - mg.OUTLINE_TOL, 0, 255).astype(np.uint8),
                       np.clip(outline + mg.OUTLINE_TOL, 0, 255).astype(np.uint8))
    ys, xs = np.nonzero((mx <= mg.PUPIL_MAX) & (mx - mn <= mg.LOW_SAT_MAX) & (outl == 0))
    dx, dy = xs + x0 - cx, ys + y0 - cy
    along, across = dx * u[0] + dy * u[1], -dx * u[1] + dy * u[0]
    inside = (along / a) ** 2 + (across / b) ** 2 <= 1
    if inside.sum() < mg.MIN_PUPIL_PIXELS:
        return None
    r = float(along[inside].max() - along[inside].min() + 1) / 2
    d = np.array(eye["pupil"]) - (cx, cy)
    dist = edge_distance(float(d @ u), float(-d[0] * u[1] + d[1] * u[0]), a, b)
    return {"pupil_r": r, "edge_dist": dist, "touching": dist < r, "touching_1px": dist < r + 1}


def read_masked(video, header: dict) -> list[tuple]:
    """(video_ms, face, openness, [per eye]) per frame; frame times as masked_gaze.analyze_video."""
    mg = ce._module("masked_gaze", ce.ANALYZER / "masked_gaze.py")
    colors = mg.MaskColors.from_options(header.get("maskOptions"))
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise ce.EvalError(f"cannot open {video}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    out, last = [], -1e18
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        vt = cap.get(cv2.CAP_PROP_POS_MSEC)
        if not vt or vt < 0 or vt < last:
            vt = len(out) * 1000.0 / fps
        last = vt
        reading, geo = mg.read_mask(frame, colors)
        eyes = [measure_pupil(frame, e, colors.outline, mg) for e in geo["eyes"]] if reading.found else [None, None]
        out.append((vt, reading.found, reading.openness, eyes))
    cap.release()
    return out


# ---- windows and table -------------------------------------------------------------------------------------------------

def windows(records: list[dict], order: str) -> list[tuple]:
    """(row name, start_ms, end_ms) on the sidecar clock."""
    segs, _ = lab.parse(records, order)
    out = []
    for proto, seg in segs.items():
        for i in seg["items"]:
            stage = i["stage"]
            if stage == "compose" or i["end"] is None:
                continue
            if stage == "grid":
                row = f"{proto} grid" if proto != "R" else f"R grid {('top', 'middle', 'bottom')[(i['pos'] - 1) // 3]}"
            else:
                row = f"{proto} keyboard" if stage == "keyboard" else f"R {pcs.OFF_NAMES[i['key'][2]]}"
            settle = 0.0 if proto == "B" and stage == "grid" else ce.SETTLE_MS
            out.append((row, i["start"] + settle, i["end"]))
    return out


def stack(per_frame: list[list], fields: tuple) -> dict:
    """field -> frames x 2 eyes array, NaN where there is nothing."""
    return {f: np.array([[np.nan if e is None or e[f] is None else float(e[f]) for e in eyes] for eyes in per_frame], float)
            for f in fields}


def _stat(values: np.ndarray, func) -> float:
    v = values[np.isfinite(values)]
    return float(func(v)) if len(v) else float("nan")


def table(wins: list[tuple], raw: dict, masked: dict, eyes=(0, 1)) -> list[dict]:
    """Percentages and medians over eye-frames of the chosen eyes; offsets in eye widths, + = down."""
    def inside(t, row):
        m = np.zeros(len(t), bool)
        for name, a, b in wins:
            if name == row:
                m |= (t >= a) & (t <= b)
        return m

    rows = []
    for row in ROWS:
        r = inside(raw["t"], row) & raw["face"]
        m = inside(masked["t"], row) & masked["face"]
        pick = lambda src, name, sel: src[name][sel][:, list(eyes)]   # noqa: E731
        pct = lambda src, name, sel: _stat(pick(src, name, sel), lambda v: 100 * v.mean())  # noqa: E731
        width = pick(raw, "width", r)
        rows.append({"row": row, "frames": int(r.sum()), "masked_frames": int(m.sum()),
                     "pct_ry_floor": pct(raw, "at_floor", r), "pct_clamped": pct(raw, "clamped", r),
                     "pct_reset": pct(raw, "reset", r),
                     "med_requested_v": _stat(pick(raw, "req_b", r) / width, np.median),
                     "med_drawn_v": _stat(pick(raw, "drawn_b", r) / width, np.median),
                     "pct_touching": pct(masked, "touching", m), "pct_touching_1px": pct(masked, "touching_1px", m),
                     "med_openness": _stat(masked["openness"][m], np.median)})
    return rows


def print_table(rows: list[dict]) -> None:
    print("  ".join(COLUMNS))
    for r in rows:
        cells = [r["row"], str(r["frames"]), str(r["masked_frames"])]
        cells += [f"{r[c]:.1f}" for c in COLUMNS[3:6]] + [f"{r[c]:+.3f}" for c in COLUMNS[6:8]]
        cells += [f"{r[c]:.1f}" for c in COLUMNS[8:10]] + [f"{r['med_openness']:.3f}"]
        print("  ".join(cells))


def plot_r(path, records: list[dict], order: str, raw: dict) -> None:
    seg = lab.parse(records, order)[0]["R"]
    t0, t1 = seg["start"], seg["end"]
    sel = (raw["t"] >= t0) & (raw["t"] <= t1)
    x = (raw["t"][sel] - t0) / 1000.0
    fig, axes = plt.subplots(2, 1, figsize=(30, 8), sharex=True, sharey=True)
    for i, ax in enumerate(axes):
        width = raw["width"][sel, i]
        ax.plot(x, raw["req_b"][sel, i] / width, color="#999999", lw=1.4, label="requested")
        ax.plot(x, raw["drawn_b"][sel, i] / width, color="#000000", lw=0.9, label="drawn (after clamp / reset)")
        ax.set_ylabel(f"{SIDES[i]} eye: vertical offset\n(eye widths, + = down)")
        ax.invert_yaxis()
        for b in pcs.bands(seg):
            a, e = (b["start"] - t0) / 1000.0, (b["end"] - t0) / 1000.0
            ax.axvspan(a, e, color=pcs.COLORS.get(b["name"], "#777777"), alpha=0.10, lw=0)
            ax.axvline(a, color="#333333", lw=0.8)
            if i == 0:
                ax.text((a + e) / 2, 1.02, b["name"], transform=ax.get_xaxis_transform(), ha="center", va="bottom")
    axes[0].legend(loc="upper right")
    axes[-1].set_xlim(0, (t1 - t0) / 1000.0)
    axes[-1].set_xlabel("seconds from segment R start (unsmoothed iris offsets)")
    fig.tight_layout()
    fig.savefig(path, dpi=100)
    plt.close(fig)


def run(folder: str) -> None:
    sidecar, records = ce.find_recording(folder)
    header = records[0]
    videos = {k: sc_.sibling_files(sidecar)[k] for k in ("raw", "masked")}
    sync = ce._module("sync_square", ce.ANALYZER / "sync_square.py")
    fits = {}
    for kind, video in videos.items():
        try:
            fits[kind] = sync.align(video, sidecar)
        except (sync.SyncError, OSError) as e:
            raise ce.EvalError(f"sync fit failed for {video.name}: {e}") from e
        f = fits[kind]
        print(f"{kind} sync: a {f.a_ms:.0f} ms, b {f.b:.5f}, residual max {f.residual_max_ms:.0f} ms, "
              f"{f.n_matched}/{f.n_logged} flashes")

    frames = list(rg.analyze_video(videos["raw"], 0.0, int(header.get("detectLongSide") or 640), ClampGeometry()))
    raw = {"t": np.array([fits["raw"].to_log_ms(t * 1000.0) for t, _, _ in frames]),
           "face": np.array([found for _, found, _ in frames]),
           **stack([rec["eyes"] if found else [None, None] for _, found, rec in frames], RAW_FIELDS)}
    shown = read_masked(videos["masked"], header)
    masked = {"t": np.array([fits["masked"].to_log_ms(f[0]) for f in shown]), "face": np.array([f[1] for f in shown]),
              "openness": np.array([f[2] for f in shown], float), **stack([f[3] for f in shown], MASKED_FIELDS)}

    out = sc_.OUT_DIR / "mask_clamp" / sc_.session_id(sidecar)
    out.mkdir(parents=True, exist_ok=True)
    wins = windows(records, header["order"])
    rows = table(wins, raw, masked)
    ce.write_csv(out / "table.csv", rows, list(COLUMNS))
    ce.write_csv(out / "table_per_eye.csv",
                 [{"eye": s, **r} for i, s in enumerate(SIDES) for r in table(wins, raw, masked, (i,))], ["eye", *COLUMNS])
    for name, data, fields in (("raw", raw, RAW_FIELDS), ("masked", masked, MASKED_FIELDS)):
        lines = [{"t_ms": data["t"][n], "eye": s, "face": int(data["face"][n]), **{f: data[f][n, i] for f in fields}}
                 for n in range(len(data["t"])) for i, s in enumerate(SIDES)]
        ce.write_csv(out / f"frames_{name}.csv", lines, ["t_ms", "eye", "face", *fields])
    plot_r(out / "R_vertical.png", records, header["order"], raw)

    print(f"\n{sc_.session_id(sidecar)} (raw columns use UNSMOOTHED iris offsets; the client draws smoothed ones)")
    print_table(rows)
    ratio = raw["iris_r"][raw["face"]] / raw["width"][raw["face"]]
    print(f"iris radius / eye width: median {np.median(ratio):.3f}, max {ratio.max():.3f} (reset needs 0.225 or more)")
    print(f"written to {out}")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python check_mask_clamp.py <recording folder>", file=sys.stderr)
        return 2
    try:
        run(argv[1])
    except ce.EvalError as e:
        print(f"CHECK FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
