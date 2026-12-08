"""Sorting test: do the calibration points of A (dots) and B (typed lines) sort R's looks into screen / keyboard / off?

    python calib_sort_test.py <recording folder>

Limited-radius Voronoi (Hessels et al. 2016): a frame takes the label of the nearest of the 10 calibration points if it
is within radius r, else "off". r is swept (Orquin, Ashby and Clarke 2016). Distances are in wobbles; sources, sync fit,
windows and point rules come from calib_eval.py and calib_fixation_compare.py. Output: out/calib_sort_test/<recording>/.
"""
from __future__ import annotations

import sys

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import calib_fixation_compare as fc  # noqa: E402
import scripted_common as sc_  # noqa: E402

METHODS = ("A", "B")
DISTANCES = {"all": (0, 1, 2, 3), "eyes": (0, 1), "head": (2, 3)}
RADII = (2, 4, 6, 8, 10, 12, 15, 20, 25, 30)
MULTIPLES = (1.0, 1.5, 2.0, 3.0)
KEYS = (*ce.POSITIONS, "kbd")
LOOKS = ("dots", "keyboard", "second screen", "phone", "above")
OFF_LOOKS = LOOKS[2:]
OFF_NAMES = {"second_screen": "second screen", "phone_desk": "phone", "above": "above"}
NEIGHBOURS = tuple((p, p + 1) for p in ce.POSITIONS if p % 3) + tuple((p, p + 3) for p in range(1, 7))


def valid_frames(src: dict) -> np.ndarray:
    return src["face"] & np.all(np.isfinite(src["sig"]), axis=1)


def calibration_points(src: dict, norm: np.ndarray, items: dict, windows: list[dict], method: str) -> np.ndarray:
    """10 x 4 (positions 1..9, keyboard) in wobbles; NaN where fewer than 5 frames."""
    t, valid = src["t"], valid_frames(src)
    points = np.full((10, 4), np.nan)
    for i, pos in enumerate(ce.POSITIONS):
        item = items[method]["items"].get(pos)
        if item is None:
            continue
        idx = fc.late_frames(t, valid, item["first_key"], item["start"], item["end"], method)
        if len(idx):
            points[i] = np.median(norm[idx], axis=0)
    kbd = next(w for w in windows if w["proto"] == method and w["key"] == "kbd")
    idx = ce.frame_mask(kbd, t) & valid
    if idx.sum() >= ce.MIN_FRAMES:
        points[9] = np.median(norm[idx], axis=0)
    return points


def distances(frames: np.ndarray, points: np.ndarray, cols: tuple) -> np.ndarray:
    d = np.linalg.norm(frames[:, None, list(cols)] - points[None, :, list(cols)], axis=2)
    return np.where(np.isfinite(d), d, np.inf)


def sort_frames(d: np.ndarray, radius: float) -> tuple[np.ndarray, np.ndarray]:
    """(label, nearest point index 0..9) per frame."""
    nearest = np.argmin(d, axis=1)
    within = d[np.arange(len(d)), nearest] <= radius
    return np.where(within, np.where(nearest == 9, "keyboard", "screen"), "off"), nearest


def shares(d: np.ndarray, radius: float, true_pos: np.ndarray | None = None) -> dict:
    label, nearest = sort_frames(d, radius)
    n = len(label)
    out = {"n_frames": n, **{f"pct_{k}": 100 * float(np.mean(label == k)) if n else float("nan")
                             for k in ("screen", "keyboard", "off")}}
    if true_pos is not None:
        screen = label == "screen"
        out["pct_correct_position"] = 100 * float(np.mean(nearest[screen] + 1 == true_pos[screen])) if screen.any() else float("nan")
    return out


def r_min(points: np.ndarray, cols: tuple) -> float:
    d = [np.linalg.norm(points[a - 1, list(cols)] - points[b - 1, list(cols)]) for a, b in NEIGHBOURS]
    d = [v for v in d if np.isfinite(v)]
    return float(np.median(d)) / 2 if d else float("nan")


def accuracy(points: np.ndarray, ref: np.ndarray, cols: tuple) -> float:
    d = np.linalg.norm(points[:9, list(cols)] - ref[:, list(cols)], axis=1)
    return float(np.mean(d[np.isfinite(d)]))


def reference_frames(src: dict, norm: np.ndarray, windows: list[dict]) -> tuple[dict, dict]:
    """{look: (frames in wobbles, true position)}, {look: (frames in the windows, skipped)}."""
    valid = valid_frames(src)
    frames = {k: ([], []) for k in LOOKS}
    counts = {k: [0, 0] for k in LOOKS}
    for w in (w for w in windows if w["proto"] == "R"):
        look = "dots" if w["stage"] == "grid" else "keyboard" if w["stage"] == "keyboard" else OFF_NAMES[w["key"]]
        inside = ce.frame_mask(w, src["t"])
        counts[look][0] += int(inside.sum())
        counts[look][1] += int((inside & ~valid).sum())
        v = norm[inside & valid]
        frames[look][0].append(v)
        frames[look][1].append(np.full(len(v), w["key"] if w["stage"] == "grid" else 0))
    return ({k: (np.concatenate(a or [np.empty((0, 4))]), np.concatenate(b or [np.empty(0, int)]))
             for k, (a, b) in frames.items()}, counts)


def evaluate(src: dict, ref: dict, items: dict, windows: list[dict]) -> dict:
    norm = src["sig"] / ref["wobble"]
    r_points = np.array([ref["points"][p] / ref["wobble"] for p in ce.POSITIONS])
    frames, counts = reference_frames(src, norm, windows)
    points = {m: calibration_points(src, norm, items, windows, m) for m in METHODS}
    rows, radii = [], []
    for m in METHODS:
        for name, cols in DISTANCES.items():
            low, acc = r_min(points[m], cols), accuracy(points[m], r_points, cols)
            radii.append({"method": m, "distance": name, "r_min": low, "accuracy_1x": acc,
                          "positions": int(np.isfinite(points[m][:9, 0]).sum()),
                          "keyboard_point": bool(np.isfinite(points[m][9, 0]))})
            d = {k: distances(v, points[m], cols) for k, (v, _) in frames.items()}
            sweep = [("wobbles", float(r), float(r)) for r in RADII] + [("accuracy_x", x, x * acc) for x in MULTIPLES] \
                + [("r_min", 1.0, low)]
            for kind, value, r in sweep:
                for look in LOOKS:
                    rows.append({"method": m, "distance": name, "radius_kind": kind, "radius_value": value,
                                 "radius_wobbles": r, "below_r_min": bool(r < low), "look": look,
                                 **shares(d[look], r, frames["dots"][1] if look == "dots" else None)})
    return {"rows": rows, "radii": radii, "counts": counts, "points": points}


def lookup(res: dict, method: str, kind: str, value: float, look: str, distance: str = "all") -> dict:
    return next(r for r in res["rows"] if (r["method"], r["distance"], r["radius_kind"], r["radius_value"], r["look"])
                == (method, distance, kind, value, look))


def print_table(source: str, res: dict) -> None:
    info = {x["method"]: x for x in res["radii"] if x["distance"] == "all"}
    print(f"\n{source}, all four signals. Cells: dots->screen / keyboard->keyboard / caught: second screen, phone, above (%)")
    for m in METHODS:
        print(f"  {m}: r_min {info[m]['r_min']:.1f}, 1x accuracy {info[m]['accuracy_1x']:.1f} wobbles, "
              f"{info[m]['positions']}/9 points")
    print(f"{'radius':10}" + "".join(f"{m + ': r  scr kbd 2nd phn abv':34}" for m in METHODS))
    sweep = [(f"{r}", "wobbles", float(r)) for r in RADII] + [(f"{x:g}x acc", "accuracy_x", x) for x in MULTIPLES] \
        + [("r_min", "r_min", 1.0)]
    for name, kind, value in sweep:
        line = f"{name:10}"
        for m in METHODS:
            got = {k: lookup(res, m, kind, value, k) for k in LOOKS}
            one = got["dots"]
            values = [one["pct_screen"], got["keyboard"]["pct_keyboard"], *(got[k]["pct_off"] for k in OFF_LOOKS)]
            mark = "*" if one["below_r_min"] else " "
            line += f"{one['radius_wobbles']:5.1f}{mark}" + "".join(f"{v:4.0f}" for v in values) + " " * 8
        print(line.rstrip())
    print("  * radius below that method's r_min")
    print("skipped frames (no face) / frames in R windows: "
          + ", ".join(f"{k} {c[1]}/{c[0]}" for k, c in res["counts"].items()))


def plot(path, source: str, res: dict) -> None:
    fig, ax = plt.subplots(figsize=(9, 8))
    for m, color in zip(METHODS, ("#0072B2", "#D55E00")):
        sweep = sorted({(r["radius_wobbles"], r["radius_kind"], r["radius_value"]) for r in res["rows"]
                        if r["method"] == m and r["distance"] == "all" and r["radius_kind"] != "r_min"})
        x = [lookup(res, m, kind, v, "dots")["pct_off"] for _, kind, v in sweep]
        caught = []
        for look, marker in zip(OFF_LOOKS, ("o", "s", "^")):
            y = [lookup(res, m, kind, v, look)["pct_off"] for _, kind, v in sweep]
            caught.append(y)
            ax.plot(x, y, marker, color=color, mfc="none", ms=6, label=f"{m} {look}")
        counts = [res["counts"][k][0] - res["counts"][k][1] for k in OFF_LOOKS]
        ax.plot(x, np.average(caught, axis=0, weights=counts), color=color, lw=1.5, label=f"{m} all off-screen")
    ax.set_xlabel("false alarm: R dot frames called off (%)")
    ax.set_ylabel("caught: off-screen frames called off (%)")
    ax.set_xlim(-2, 102)
    ax.set_ylim(-2, 102)
    ax.grid(alpha=0.3)
    ax.legend(loc="lower right", fontsize=8)
    ax.set_title(f"{source}: radius sweep, all four signals (smaller radius = further right)")
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def run(folder: str) -> None:
    sidecar, records = ce.find_recording(folder)
    header, order = records[0], records[0]["order"]
    sync = ce._module("sync_square", ce.ANALYZER / "sync_square.py")
    sources = {"sidecar": ce.sidecar_source(records)}
    for kind in ("raw", "masked"):
        video = sc_.sibling_files(sidecar)[kind]
        try:
            fit = sync.align(video, sidecar)
        except (sync.SyncError, OSError) as e:
            raise ce.EvalError(f"sync fit failed for {video.name}: {e}") from e
        sources[kind] = ce.video_source(kind, video, sidecar, header, fit, False)
    items = fc.grid_items(records, order)
    windows = ce.windows_from_records(records, order)

    print(f"{sc_.session_id(sidecar)}  protocol {header['protocolVersion']}")
    out = sc_.OUT_DIR / "calib_sort_test" / sc_.session_id(sidecar)
    out.mkdir(parents=True, exist_ok=True)
    tables: dict = {"shares": [], "radii": [], "points": [], "skipped": []}
    for name, src in sources.items():
        ref = fc.reference(records, order, src)
        res = evaluate(src, ref, items, windows)
        tables["shares"] += [{"source": name, **r} for r in res["rows"]]
        tables["radii"] += [{"source": name, **r} for r in res["radii"]]
        tables["points"] += [{"source": name, "method": m, "point": key, **dict(zip(fc.FIELDS, p))}
                             for m, pts in res["points"].items() for key, p in zip(KEYS, pts)]
        tables["skipped"] += [{"source": name, "look": k, "frames": c[0], "skipped": c[1]} for k, c in res["counts"].items()]
        print_table(name, res)
        plot(out / f"{name}.png", name, res)
    columns = {"shares": ["source", "method", "distance", "radius_kind", "radius_value", "radius_wobbles", "below_r_min",
                          "look", "n_frames", "pct_screen", "pct_keyboard", "pct_off", "pct_correct_position"],
               "radii": ["source", "method", "distance", "r_min", "accuracy_1x", "positions", "keyboard_point"],
               "points": ["source", "method", "point", *fc.FIELDS], "skipped": ["source", "look", "frames", "skipped"]}
    for name, rows in tables.items():
        ce.write_csv(out / f"{name}.csv", rows, columns[name])
    print("\nr_min / 1x accuracy (wobbles)")
    for r in tables["radii"]:
        print(f"  {r['source']:8}{r['method']}  {r['distance']:5} {r['r_min']:6.1f} / {r['accuracy_1x']:.1f}")
    print(f"written to {out}\n")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python calib_sort_test.py <recording folder>", file=sys.stderr)
        return 2
    try:
        run(argv[1])
    except ce.EvalError as e:
        print(f"SORT TEST FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
