"""Mapping test: a function from gaze and head signals to screen position, fitted on the 9 calibration points.

    python calib_map_test.py <recording folder> [--delay 0 1.0 1.5]

Screen units: x in screen widths, y in screen heights, (0,0) top left. Calibration points and R frames come from
calib_sort_test.py (readers, sync fit and windows from calib_eval.py). Output: out/calib_map_test/<recording>/.

Scoring delay d (R windows only; calibration points are unchanged): an R window is scored from max(0.5 s, d) after the
instruction to its end, so d = 0 is the usual rule. M1r is the main model; the others are kept for reference.
d = 1.0 s is published (Blignaut and Wium skipped the first 1000 ms after a target, as summarised by Lohr et al. 2019,
arXiv 1912.02083). d = 1.5 s comes from the 7 Dec dry-run plots (head still moving 1 to 1.5 s after a target change).
"""
from __future__ import annotations

import sys

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import calib_fixation_compare as fc  # noqa: E402
import calib_sort_test as st  # noqa: E402
import scripted_common as sc_  # noqa: E402

SOURCES = ("masked", "raw", "sidecar")
MODELS = ("M1", "M1r", "M2r", "M3r")
XS, YS = (0.03, 0.50, 0.97), (0.04, 0.50, 0.96)
TARGETS = np.array([(XS[(p - 1) % 3], YS[(p - 1) // 3]) for p in ce.POSITIONS])
ALPHAS = np.logspace(-3, 3, 13)
MARGINS = (0.0, 0.05, 0.10, 0.15, 0.20, 0.30)
MULTIPLES = (1.0, 2.0)
DELAYS = (0.0, 1.0, 1.5)
FEW_FRAMES = 10
LABELS = ("screen", "above", "below", "left", "right")
TRUTH = {"dots": "screen", "keyboard": "below", "phone": "below", "above": "above", "second screen": None}  # None: any but screen
AXIS_COLS = ((0, 2), (1, 3))          # x: eye and head left/right; y: eye and head up/down


# ---- models ----------------------------------------------------------------------------------------------------------

def terms(z: np.ndarray, model: str, axis: int) -> np.ndarray:
    if model == "M2r":
        return z
    a, b = z[:, AXIS_COLS[axis][0]], z[:, AXIS_COLS[axis][1]]
    return np.stack([a, b, a * a, b * b, a * b] if model == "M3r" else [a, b], axis=1)


def solve(X: np.ndarray, y: np.ndarray, alpha: float) -> np.ndarray:
    """[intercept, weights]; the intercept is not penalised. alpha 0 = least squares."""
    xm, ym = X.mean(axis=0), y.mean()
    Xc, yc = X - xm, y - ym
    w = np.linalg.lstsq(Xc, yc, rcond=None)[0] if alpha == 0 else \
        np.linalg.solve(Xc.T @ Xc + alpha * np.eye(X.shape[1]), Xc.T @ yc)
    return np.concatenate([[ym - xm @ w], w])


def predict(w: np.ndarray, X: np.ndarray) -> np.ndarray:
    return w[0] + X @ w[1:]


def loto(X: np.ndarray, y: np.ndarray, alpha: float) -> np.ndarray:
    """Leave-one-target-out predictions."""
    keep = ~np.eye(len(y), dtype=bool)
    return np.array([predict(solve(X[k], y[k], alpha), X[i:i + 1])[0] for i, k in enumerate(keep)])


def fit(points: np.ndarray, targets: np.ndarray, model: str) -> dict:
    """points: 9 x 4 signals. Standardised on these rows; x and y fitted separately."""
    mean, std = points.mean(axis=0), points.std(axis=0)
    if np.any(std == 0):
        raise ce.EvalError("a signal is constant over the calibration points")
    z = (points - mean) / std
    out = {"mean": mean, "std": std, "model": model, "weights": [], "alpha": [], "loto": np.empty_like(targets)}
    for axis in (0, 1):
        X, y = terms(z, model, axis), targets[:, axis]
        alpha = 0.0 if model == "M1" else float(min(ALPHAS, key=lambda a: np.mean((loto(X, y, a) - y) ** 2)))
        out["alpha"].append(alpha)
        out["weights"].append(solve(X, y, alpha))
        out["loto"][:, axis] = loto(X, y, alpha)
    return out


def estimate(f: dict, signals: np.ndarray) -> np.ndarray:
    z = (signals - f["mean"]) / f["std"]
    return np.stack([predict(f["weights"][axis], terms(z, f["model"], axis)) for axis in (0, 1)], axis=1)


# ---- scores ----------------------------------------------------------------------------------------------------------

def errors(estimated: np.ndarray, true: np.ndarray, aspect: float) -> dict:
    """aspect = screen height / width, so the Euclidean error is in screen widths."""
    d = estimated - true
    parts = {"x": np.abs(d[:, 0]), "y": np.abs(d[:, 1]), "dist": np.hypot(d[:, 0], d[:, 1] * aspect)}
    return {f"{k}_{n}": float(f(v)) for k, v in parts.items() for n, f in (("mean", np.mean), ("worst", np.max))}


def sort_points(p: np.ndarray, margin: float) -> tuple[np.ndarray, np.ndarray]:
    """(label, is_corner). Outside on two sides: the larger overshoot wins (tie: above / below)."""
    over = np.stack([-margin - p[:, 1], p[:, 1] - 1 - margin, -margin - p[:, 0], p[:, 0] - 1 - margin], axis=1)
    over = np.maximum(over, 0)                   # above, below, left, right
    outside = over.max(axis=1) > 0
    label = np.where(outside, np.array(LABELS[1:])[np.argmax(over, axis=1)], "screen")
    corner = (over[:, :2].max(axis=1) > 0) & (over[:, 2:].max(axis=1) > 0)
    return label, corner


def cell(estimated: np.ndarray, margin: float, look: str) -> dict:
    label, corner = sort_points(estimated, margin)
    n = len(label)
    pct = lambda mask: 100 * float(np.mean(mask)) if n else float("nan")  # noqa: E731
    truth = TRUTH[look]
    return {"n_frames": n, **{f"pct_{k}": pct(label == k) for k in LABELS}, "n_corner": int(corner.sum()),
            "pct_correct": pct(label != "screen" if truth is None else label == truth)}


# ---- scoring delay ------------------------------------------------------------------------------------------------

def delayed(windows: list[dict], d: float) -> list[dict]:
    """R windows start at max(0.5 s, d) after the instruction; A and B windows are untouched."""
    shift = max(0.0, d * 1000.0 - ce.SETTLE_MS)
    return [{**w, "t0": w["t0"] + shift} if w["proto"] == "R" and w["t0"] is not None else w for w in windows]


def skipped_start(windows: list[dict], d: float) -> list[dict]:
    """The part of each R window that the delay leaves out."""
    return [{**w, "t1": late["t0"], "closed": False} for w, late in zip(windows, delayed(windows, d))
            if w["proto"] == "R" and w["t0"] is not None]


def window_counts(src: dict, windows: list[dict]) -> dict:
    """Scored frames per single R window."""
    valid = st.valid_frames(src)
    return {w["key"]: int((ce.frame_mask(w, src["t"]) & valid).sum()) for w in windows if w["proto"] == "R"}


# ---- one source and method -------------------------------------------------------------------------------------------

def evaluate(points: np.ndarray, frames: dict, aspect: float) -> dict:
    if not np.all(np.isfinite(points)):
        raise ce.EvalError(f"calibration points missing at positions {list(np.flatnonzero(~np.isfinite(points[:, 0])) + 1)}")
    out = {}
    for model in MODELS:
        f = fit(points, TARGETS, model)
        est = {look: estimate(f, v) for look, (v, _) in frames.items()}
        true_pos = frames["dots"][1]
        present = [p for p in ce.POSITIONS if np.any(true_pos == p)]
        medians = np.array([np.median(est["dots"][true_pos == p], axis=0) for p in present])
        acc = errors(medians, TARGETS[[p - 1 for p in present]], aspect)
        sweep = [("fixed", m, m) for m in MARGINS] + [("accuracy_x", k, k * acc["dist_mean"]) for k in MULTIPLES]
        sorting = [{"margin_kind": kind, "margin_value": value, "margin": m, "look": look, **cell(est[look], m, look)}
                   for kind, value, m in sweep for look in st.LOOKS]
        spread = {}
        for look in ("keyboard", "phone"):
            med = np.median(est[look], axis=0)
            mad = ce.mad(est[look])
            spread[look] = {"n_frames": len(est[look]), "median_x": med[0], "median_y": med[1], "mad_x": mad[0], "mad_y": mad[1]}
        spread["phone"]["pct_below_keyboard_median"] = \
            100 * float(np.mean(est["phone"][:, 1] > spread["keyboard"]["median_y"]))
        out[model] = {"fit": f, "calibration": errors(f["loto"], TARGETS, aspect), "accuracy": acc, "estimates": est,
                      "dot_medians": dict(zip(present, medians)), "sorting": sorting, "spread": spread}
    return out


def plot(path, title: str, res: dict, aspect: float, faded: dict | None = None) -> None:
    fig, ax = plt.subplots(figsize=(12, 9))
    ax.add_patch(plt.Rectangle((0, 0), 1, 1, fill=False, lw=1.5))
    for look, color in zip(st.LOOKS, ("#0072B2", "#000000", "#D55E00", "#CC79A7", "#009E73")):
        v = res["estimates"][look]
        ax.scatter(v[:, 0], v[:, 1], s=7, color=color, alpha=0.45, label=look)
        if faded is not None and len(faded[look]):
            ax.scatter(faded[look][:, 0], faded[look][:, 1], s=7, color=color, alpha=0.10)
    ax.plot(TARGETS[:, 0], TARGETS[:, 1], "+", color="red", ms=14, mew=2, label="calibration targets")
    for p, med in res["dot_medians"].items():
        true = TARGETS[p - 1]
        ax.plot([true[0], med[0]], [true[1], med[1]], color="#555555", lw=1)
        ax.plot(*med, "o", mfc="white", color="#0072B2", ms=8)
        ax.annotate(str(p), true, textcoords="offset points", xytext=(7, 5), fontsize=10, color="red")
    ax.set_aspect(aspect)
    ax.invert_yaxis()
    ax.set_xlabel("x (screen widths)")
    ax.set_ylabel("y (screen heights)")
    ax.grid(alpha=0.3)
    ax.legend(loc="center left", bbox_to_anchor=(1.01, 0.5), fontsize=9)
    ax.set_title(title)
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def load_sources(sidecar, records: list[dict]) -> dict:
    """Same calls as calib_sort_test.run."""
    sync = ce._module("sync_square", ce.ANALYZER / "sync_square.py")
    sources = {"sidecar": ce.sidecar_source(records)}
    for kind in ("raw", "masked"):
        video = sc_.sibling_files(sidecar)[kind]
        try:
            fit_ = sync.align(video, sidecar)
        except (sync.SyncError, OSError) as e:
            raise ce.EvalError(f"sync fit failed for {video.name}: {e}") from e
        sources[kind] = ce.video_source(kind, video, sidecar, records[0], fit_, False)
    return sources


def run(folder: str, delays: tuple = DELAYS) -> None:
    sidecar, records = ce.find_recording(folder)
    header, order = records[0], records[0]["order"]
    sources = load_sources(sidecar, records)
    items = fc.grid_items(records, order)
    windows = ce.windows_from_records(records, order)
    aspect = header["screen"]["height"] / header["screen"]["width"]
    out = sc_.OUT_DIR / "calib_map_test" / sc_.session_id(sidecar)
    out.mkdir(parents=True, exist_ok=True)
    print(f"{sc_.session_id(sidecar)}  screen {header['screen']['width']}x{header['screen']['height']}")

    tables: dict = {k: [] for k in ("calibration", "accuracy", "sorting", "keyboard_phone", "dot_windows", "frames")}
    for source in SOURCES:
        src = sources[source]
        for d in delays:
            scored = delayed(windows, d)
            frames, counts = st.reference_frames(src, src["sig"], scored)
            single = window_counts(src, scored)
            tables["frames"] += [{"source": source, "delay": d, "window": k, "frames": n} for k, n in single.items()]
            few = {k: n for k, n in single.items() if n < FEW_FRAMES}
            print(f"{source} d={d:g}: frames " + ", ".join(f"{k} {c[0] - c[1]}" for k, c in counts.items())
                  + f"; skipped (no face) {sum(c[1] for c in counts.values())}; smallest window {min(single.values())}"
                  + (f"; UNDER {FEW_FRAMES}: {few}" if few else ""))
            for method in st.METHODS:
                # signals are standardised in the fit, so they are passed in their own units, not in wobbles
                points = st.calibration_points(src, src["sig"], items, windows, method)[:9]
                for model, res in evaluate(points, frames, aspect).items():
                    key = {"source": source, "method": method, "model": model, "delay": d}
                    if d == delays[0]:
                        alpha = dict(zip(("alpha_x", "alpha_y"), res["fit"]["alpha"]))
                        tables["calibration"].append({"source": source, "method": method, "model": model, **alpha,
                                                      **res["calibration"]})
                    tables["accuracy"].append({**key, **res["accuracy"]})
                    tables["sorting"] += [{**key, **r} for r in res["sorting"]]
                    tables["keyboard_phone"] += [{**key, "look": k, **v} for k, v in res["spread"].items()]
                    tables["dot_windows"] += [{**key, "pos": p, "true_x": TARGETS[p - 1][0], "true_y": TARGETS[p - 1][1],
                                               "est_x": m[0], "est_y": m[1]} for p, m in res["dot_medians"].items()]
                    if model == "M1r":
                        before = st.reference_frames(src, src["sig"], skipped_start(windows, d))[0]
                        plot(out / f"{source}_{method}_d{d:.1f}.png",
                             f"{sc_.session_id(sidecar)}: {source}, method {method}, M1r, delay {d:g} s",
                             res, aspect, {k: estimate(res["fit"], v) for k, (v, _) in before.items()})
    for name, rows in tables.items():
        columns = list(dict.fromkeys(k for r in rows for k in r))
        ce.write_csv(out / f"{name}.csv", rows, columns)
    print(f"written to {out}")


def main(argv: list[str]) -> int:
    args, delays = argv[1:], DELAYS
    if "--delay" in args:
        i = args.index("--delay")
        args, values = args[:i], args[i + 1:]
        delays = tuple(float(v) for v in values)
    if len(args) != 1 or not delays:
        print("usage: python calib_map_test.py <recording folder> [--delay 0 1.0 1.5]", file=sys.stderr)
        return 2
    try:
        run(args[0], delays)
    except ce.EvalError as e:
        print(f"MAP TEST FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
