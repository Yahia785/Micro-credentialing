"""Three ways of choosing the frames that count as "looking at the target" for method B (A as baseline), against R.

    python calib_fixation_compare.py <recording folder>

Sources, signals, sync fit, reader cache and R windows as calib_eval.py. All distances are in "wobbles" (the person's
median MAD over R's dot windows). Output: out/calib_fixation_compare/<recording>/. No images from the videos.
"""
from __future__ import annotations

import sys
import warnings

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import calib_eval as ce  # noqa: E402
import check_calib_lab as lab  # noqa: E402
import scripted_common as sc_  # noqa: E402

IDT_SETTINGS = tuple((ms, limit) for ms in (100, 200) for limit in (1, 2, 3))
SETTINGS = (*(f"idt_{ms}ms_{limit}w" for ms, limit in IDT_SETTINGS), "i2mc", "late")
FIELDS = ("eye_x", "eye_y", "head_x", "head_y")
PROTOS = ("B", "A")

# I2MC: what had to change. Everything not listed keeps the package default.
I2MC_FREQ = 30                      # nominal camera rate
I2MC_RATE_CHANGES = {"downsampFilter": False,   # the filter needs >= 25 samples per 0.2 s window; there are 6
                     "downsamples": [2]}        # 5 and 10 leave 2 and 1 samples of those 6
I2MC_MERGE_PX = 30.0                # package default maxMergeDist
DOT_SPAN_X, DOT_SPAN_Y = 0.94, 0.92  # client calibLab.ts: dots at 3..97 % of width, 4..96 % of height


# ---- methods ---------------------------------------------------------------------------------------------------------

def dispersion(xy: np.ndarray) -> float:
    return float(np.sum(xy.max(axis=0) - xy.min(axis=0)))


def idt(t: np.ndarray, xy: np.ndarray, min_ms: float, limit: float) -> list[tuple[int, int]]:
    """I-DT (Salvucci and Goldberg 2000): inclusive index ranges. A frame with no signal ends a fixation."""
    ok = np.all(np.isfinite(xy), axis=1)
    out, i, n = [], 0, len(t)
    while i < n:
        j = i
        while j < n and ok[j] and t[j] - t[i] < min_ms:
            j += 1
        if j >= n or not ok[j]:
            if j >= n:
                break
            i = j + 1
        elif dispersion(xy[i:j + 1]) > limit:
            i += 1
        else:
            while j + 1 < n and ok[j + 1] and dispersion(xy[i:j + 2]) <= limit:
                j += 1
            out.append((i, j))
            i = j + 1
    return out


def i2mc_parameters(screen_w: float, screen_h: float, screen_px: float) -> dict:
    """screen_w/h: screen size in wobbles. maxdisp keeps the package rule 0.2 * sqrt(2) * xres."""
    return {"xres": screen_w, "yres": screen_h, "freq": I2MC_FREQ, "missingx": -1e9, "missingy": -1e9,
            "maxMergeDist": I2MC_MERGE_PX * screen_w / screen_px, **I2MC_RATE_CHANGES}


def i2mc(t: np.ndarray, xy: np.ndarray, options: dict) -> list[tuple[int, int]]:
    from I2MC import I2MC
    import pandas as pd
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        fix = I2MC(pd.DataFrame({"time": t, "average_X": xy[:, 0], "average_Y": xy[:, 1]}), dict(options), logging=False)[0]
    if fix is False:
        raise ce.EvalError("I2MC stopped: too many clustering errors")
    return [(int(a), int(b)) for a, b in zip(fix["start"], fix["end"])]


def longest_inside(t: np.ndarray, fixations: list, inside: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Frame indices of the longest fixation, each cut to the item window; empty if none."""
    best, best_ms = np.empty(0, int), 0.0
    for a, b in fixations:
        idx = np.arange(a, b + 1)
        idx = idx[inside[idx] & valid[idx]]
        if len(idx) > 1 and t[idx[-1]] - t[idx[0]] > best_ms:
            best, best_ms = idx, t[idx[-1]] - t[idx[0]]
    return best


def late_frames(t: np.ndarray, valid: np.ndarray, first_key: float | None, start: float, end: float, proto: str) -> np.ndarray:
    """B: first_key to item end. A has no key, so its whole dot window. Empty if fewer than 5 frames."""
    t0 = first_key if proto == "B" else start
    if t0 is None:
        return np.empty(0, int)
    idx = np.flatnonzero((t >= t0) & (t <= end) & valid)
    return idx if len(idx) >= ce.MIN_FRAMES else np.empty(0, int)


# ---- one source ------------------------------------------------------------------------------------------------------

def reference(records: list[dict], order: str, src: dict) -> dict:
    """Wobble per signal, R points and the R horizontal / vertical eye span, from calib_eval's own R windows."""
    stats = {(w["proto"], w["key"]): ce.window_stats(w, src)
             for w in ce.windows_from_records(records, order) if w["proto"] == "R"}
    return {"wobble": ce.normal_spread(stats), "span": ce.reference_span(stats),
            "points": {key: stats[("R", key)]["median"] for key in (*ce.POSITIONS, "kbd")}}


def grid_items(records: list[dict], order: str) -> dict:
    segs, _ = lab.parse(records, order)
    return {p: {"start": segs[p]["start"], "end": segs[p]["end"],
                "items": {i["pos"]: i for i in segs[p]["items"] if i["stage"] == "grid" and i["end"] is not None}}
            for p in PROTOS}


def point_row(setting: str, proto: str, pos: int, idx: np.ndarray, t: np.ndarray, norm: np.ndarray, ref: np.ndarray) -> dict:
    """norm: signals in wobbles; ref: R point in wobbles."""
    row = {"setting": setting, "proto": proto, "pos": pos, "usable": bool(len(idx)), "n_frames": len(idx)}
    if len(idx):
        v = norm[idx]
        med = np.median(v, axis=0)
        row.update({"from_ms": t[idx[0]], "to_ms": t[idx[-1]]})
        for i, f in enumerate(FIELDS):
            row[f], row[f"err_{f}"], row[f"mad_{f}"] = med[i], med[i] - ref[i], ce.mad(v)[i]
    return row


def evaluate(src: dict, ref: dict, items: dict, screen_px: tuple) -> tuple[list[dict], dict]:
    wobble = ref["wobble"]
    norm = src["sig"] / wobble
    t = src["t"]
    valid = src["face"] & np.all(np.isfinite(norm), axis=1)
    eyes = np.where(valid[:, None], norm[:, :2], np.nan)
    options = i2mc_parameters(abs(ref["span"][0]) / wobble[0] / DOT_SPAN_X, abs(ref["span"][1]) / wobble[1] / DOT_SPAN_Y,
                              screen_px[0])
    rows = []
    for proto, seg in items.items():
        s = np.flatnonzero((t >= seg["start"]) & (t <= seg["end"]))
        marks = [(int(s[a]), int(s[b])) for a, b in i2mc(t[s], eyes[s], options)]
        for pos in ce.POSITIONS:
            item = seg["items"].get(pos)
            inside = np.zeros(len(t), bool) if item is None else (t >= item["start"]) & (t <= item["end"])
            own = np.flatnonzero(inside)
            found = {}
            for (ms, limit), name in zip(IDT_SETTINGS, SETTINGS):
                fix = [(int(own[a]), int(own[b])) for a, b in idt(t[own], eyes[own], ms, limit)]
                found[name] = longest_inside(t, fix, inside, valid)
            found["i2mc"] = longest_inside(t, marks, inside, valid)
            found["late"] = np.empty(0, int) if item is None else \
                late_frames(t, valid, item["first_key"], item["start"], item["end"], proto)
            rows += [point_row(name, proto, pos, found[name], t, norm, ref["points"][pos] / wobble) for name in SETTINGS]
    return rows, options


def summarise(rows: list[dict]) -> list[dict]:
    out = []
    for setting in SETTINGS:
        for proto in PROTOS:
            use = [r for r in rows if r["setting"] == setting and r["proto"] == proto and r["usable"]]
            s = {"setting": setting, "proto": proto, "usable": len(use)}
            for f in FIELDS:
                err = [abs(r[f"err_{f}"]) for r in use]
                s[f"acc_mean_{f}"] = float(np.mean(err)) if use else float("nan")
                s[f"acc_max_{f}"] = float(np.max(err)) if use else float("nan")
                s[f"prec_{f}"] = float(np.mean([r[f"mad_{f}"] for r in use])) if use else float("nan")
            out.append(s)
    return out


def print_summary(source: str, summary: list[dict]) -> None:
    print(f"\n{source}: |point - R| mean/max and mean MAD, in wobbles")
    print(f"{'setting':14}{'set':4}{'n/9':5}" + "".join(f"{f:>12}" for f in FIELDS) + "   precision " + " ".join(FIELDS))
    for s in summary:
        acc = "".join(f"{s[f'acc_mean_{f}']:6.1f}/{s[f'acc_max_{f}']:<5.1f}" for f in FIELDS)
        print(f"{s['setting']:14}{s['proto']:4}{s['usable']:<5}{acc}   " + " ".join(f"{s[f'prec_{f}']:.2f}" for f in FIELDS))


def plot(path, source: str, ref: dict, rows: list[dict]) -> None:
    r = {p: ref["points"][p] / ref["wobble"] for p in ce.POSITIONS}
    fig, axes = plt.subplots(2, 4, figsize=(22, 11), sharex=True, sharey=True)
    for ax, setting in zip(axes.flat, SETTINGS):
        marker, color = ("o", "#0072B2") if setting.startswith("idt") else \
            ("s", "#D55E00") if setting == "i2mc" else ("D", "#007a4d")
        for p, v in r.items():
            ax.plot(v[0], v[1], "^", color="black", ms=8)
            ax.annotate(str(p), v[:2], textcoords="offset points", xytext=(5, 4), fontsize=9)
        for row in (x for x in rows if x["setting"] == setting and x["proto"] == "B" and x["usable"]):
            a = r[row["pos"]]
            ax.plot([a[0], row["eye_x"]], [a[1], row["eye_y"]], color=color, lw=0.6, alpha=0.5)
            ax.plot(row["eye_x"], row["eye_y"], marker, color=color, ms=6)
            ax.annotate(str(row["pos"]), (row["eye_x"], row["eye_y"]), textcoords="offset points", xytext=(4, -9),
                        fontsize=9, color=color)
        ax.set_title(setting)
        ax.grid(alpha=0.3)
    axes[0, 0].invert_yaxis()
    fig.supxlabel("eye left/right (wobbles)")
    fig.supylabel("eye up/down (wobbles, down = larger)")
    fig.suptitle(f"{source}: black triangles = R dots, coloured = B points, numbered by position")
    fig.tight_layout()
    fig.savefig(path, dpi=100)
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
    items = grid_items(records, order)
    screen_px = (header["screen"]["width"], header["screen"]["height"])

    out = sc_.OUT_DIR / "calib_fixation_compare" / sc_.session_id(sidecar)
    out.mkdir(parents=True, exist_ok=True)
    points, summaries, refs = [], [], []
    for name, src in sources.items():
        ref = reference(records, order, src)
        rows, options = evaluate(src, ref, items, screen_px)
        summary = summarise(rows)
        points += [{"source": name, **r} for r in rows]
        summaries += [{"source": name, **s} for s in summary]
        for key, v in (("wobble (signal units)", ref["wobble"]), *((f"R {k} (wobbles)", p / ref["wobble"])
                                                                  for k, p in ref["points"].items())):
            refs.append({"source": name, "what": key, **dict(zip(FIELDS, v))})
        plot(out / f"{name}_eyes.png", name, ref, rows)
        print_summary(name, summary)
        print("wobble: " + ", ".join(f"{f} {v:.4g}" for f, v in zip(ce.SOURCE_FIELDS[name], ref["wobble"])))
        print(f"I2MC: screen {options['xres']:.1f} x {options['yres']:.1f} wobbles, maxMergeDist {options['maxMergeDist']:.2f}")

    ce.write_csv(out / "points.csv", points, ["source", "setting", "proto", "pos", "usable", "n_frames", "from_ms", "to_ms",
                                              *FIELDS, *(f"err_{f}" for f in FIELDS), *(f"mad_{f}" for f in FIELDS)])
    ce.write_csv(out / "summary.csv", summaries, list(summaries[0]))
    ce.write_csv(out / "reference.csv", refs, ["source", "what", *FIELDS])
    print(f"\nwritten to {out}")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python calib_fixation_compare.py <recording folder>", file=sys.stderr)
        return 2
    try:
        run(argv[1])
    except ce.EvalError as e:
        print(f"COMPARE FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
