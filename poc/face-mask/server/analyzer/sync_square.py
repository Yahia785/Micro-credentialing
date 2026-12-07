"""Align a recorded video with its sidecar from the flashing sync square alone (numpy and opencv only).

    python -m analyzer.sync_square <video> <sidecar> [--out file.json]

Fits video_ms = a + b * log_ms. "video_ms" is OpenCV's CAP_PROP_POS_MSEC (first frame = 0), the time base the other
video readers here use. "log_ms" is the sidecar clock (frame t). Do not also add recorderStartMs.

    fit = align(video, sidecar)
    fit.to_video_ms(t)      # sidecar -> video
    fit.to_log_ms(vt)       # video -> sidecar
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

import cv2
import numpy as np

MIN_MATCHES = 3
MAX_OFFSET_MS = 5000.0       # the video cannot be further than this from the sidecar clock
MATCH_TOL_MS = 200.0
OUTLIER_FLOOR_MS = 60.0      # residuals below this are never rejected (about two frames)
RATE_MIN_SPAN_MS = 30_000.0  # with a shorter span the rate cannot be measured: b is fixed at 1
MAX_RATE_ERROR = 0.02
MIN_CONTRAST = 80.0          # brightness between the ON and OFF clusters (0..255)


class SyncError(RuntimeError):
    pass


@dataclass
class SyncFit:
    a_ms: float
    b: float
    rate_fitted: bool
    residual_median_ms: float
    residual_max_ms: float
    n_logged: int
    n_found: int
    n_matched: int
    unmatched_logged_ms: list[float]     # sidecar clock
    unmatched_video_ms: list[float]      # video clock

    def to_video_ms(self, log_ms: float) -> float:
        return self.a_ms + self.b * log_ms

    def to_log_ms(self, video_ms: float) -> float:
        return (video_ms - self.a_ms) / self.b


def read_sidecar_sync(path: str | Path) -> tuple[dict, list[float]]:
    """(syncSquare header block, logged flash start times in ms)."""
    square, times = None, []
    with Path(path).open(encoding="utf-8") as fh:
        for line in fh:
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                continue
            if r.get("type") == "header":
                square = r.get("syncSquare")
                width = r.get("width")
            elif r.get("type") == "sync":
                times.append(float(r["t"]))
    if not square:
        raise SyncError(f"{path}: no syncSquare in the header (recorded without the sync square)")
    return {**square, "frame_width": width}, sorted(times)


def read_brightness(video: str | Path, square: dict) -> tuple[np.ndarray, np.ndarray]:
    """(time in ms, mean brightness of the inner part of the square) for every frame."""
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise SyncError(f"cannot open video {video}")
    times, values = [], []
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            s = frame.shape[1] / square["frame_width"]
            x, y, n = square["x"] * s, square["y"] * s, square["size"] * s
            inner = frame[int(y + n / 4): int(y + 3 * n / 4) + 1, int(x + n / 4): int(x + 3 * n / 4) + 1]
            times.append(cap.get(cv2.CAP_PROP_POS_MSEC))
            values.append(float(inner.mean()))
    finally:
        cap.release()
    t = np.array(times)
    if len(t) < 2 or np.any(np.diff(t) <= 0):
        raise SyncError(f"{video}: frame timestamps are missing or not increasing")
    return t, np.array(values)


def on_starts(times: np.ndarray, values: np.ndarray) -> list[float]:
    """Times of the first frame of each ON run. A run already ON at frame 0 has no known start and is left out."""
    lo, hi = float(values.min()), float(values.max())
    for _ in range(20):                          # two-cluster means: ON frames are rare, so percentiles would not do
        upper = values > (lo + hi) / 2
        if upper.all() or not upper.any():
            break
        lo, hi = float(values[~upper].mean()), float(values[upper].mean())
    if hi - lo < MIN_CONTRAST:
        return []
    on = values > (lo + hi) / 2
    return [float(times[i]) for i in range(1, len(on)) if on[i] and not on[i - 1]]


def _pairs(logged: np.ndarray, found: np.ndarray, a: float, b: float, tol: float) -> list[tuple[int, int]]:
    """One-to-one nearest matches, closest first."""
    cand = sorted((abs(v - (a + b * t)), i, j) for i, t in enumerate(logged) for j, v in enumerate(found)
                  if abs(v - (a + b * t)) <= tol)
    used_i, used_j, out = set(), set(), []
    for _, i, j in cand:
        if i not in used_i and j not in used_j:
            used_i.add(i)
            used_j.add(j)
            out.append((i, j))
    return sorted(out)


def fit_flashes(logged_ms: list[float], found_ms: list[float]) -> SyncFit:
    logged, found = np.array(logged_ms, float), np.array(found_ms, float)
    too_few = (f"fewer than {MIN_MATCHES} flashes match (logged {len(logged)}, found in video {len(found)}, "
               "matched {})")
    if min(len(logged), len(found)) < MIN_MATCHES:
        raise SyncError(too_few.format("at most " + str(min(len(logged), len(found)))))
    # coarse offset: the pair difference that explains the most flashes
    best: tuple = (0, 0.0, 0.0)
    for a in (v - t for t in logged for v in found):
        if abs(a) <= MAX_OFFSET_MS:
            p = _pairs(logged, found, a, 1.0, MATCH_TOL_MS)
            err = sum(abs(found[j] - logged[i] - a) for i, j in p)
            if (len(p), -err) > (best[0], -best[1]):
                best = (len(p), err, a)
    pairs = _pairs(logged, found, best[2], 1.0, MATCH_TOL_MS)
    a, b, fitted = best[2], 1.0, False
    for _ in range(10):
        if len(pairs) < MIN_MATCHES:
            raise SyncError(too_few.format(len(pairs)))
        x = logged[[i for i, _ in pairs]]
        y = found[[j for _, j in pairs]]
        fitted = bool(np.ptp(x) >= RATE_MIN_SPAN_MS)
        if fitted:
            b, a = (float(v) for v in np.polyfit(x, y, 1))
        else:
            b, a = 1.0, float(np.median(y - x))
        res = y - (a + b * x)
        limit = max(OUTLIER_FLOOR_MS, 3 * 1.4826 * float(np.median(np.abs(res - np.median(res)))))
        worst = int(np.argmax(np.abs(res)))
        if abs(res[worst]) <= limit:
            break
        del pairs[worst]                          # one at a time, then fit again
    if len(pairs) < MIN_MATCHES:
        raise SyncError(too_few.format(len(pairs)))
    if abs(b - 1) > MAX_RATE_ERROR:
        raise SyncError(f"implausible clock rate {b:.4f}: the flashes were probably matched wrongly")
    res = np.abs([found[j] - (a + b * logged[i]) for i, j in pairs])
    mi, mj = {i for i, _ in pairs}, {j for _, j in pairs}
    return SyncFit(
        a_ms=a, b=b, rate_fitted=fitted,
        residual_median_ms=float(np.median(res)), residual_max_ms=float(res.max()),
        n_logged=len(logged), n_found=len(found), n_matched=len(pairs),
        unmatched_logged_ms=[float(t) for i, t in enumerate(logged) if i not in mi],
        unmatched_video_ms=[float(v) for j, v in enumerate(found) if j not in mj],
    )


def align(video: str | Path, sidecar: str | Path) -> SyncFit:
    square, logged = read_sidecar_sync(sidecar)
    return fit_flashes(logged, on_starts(*read_brightness(video, square)))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m analyzer.sync_square", description=__doc__.splitlines()[0])
    ap.add_argument("video")
    ap.add_argument("sidecar")
    ap.add_argument("--out", help="also write the result as JSON")
    args = ap.parse_args(argv)
    try:
        fit = align(args.video, args.sidecar)
    except (SyncError, OSError) as e:
        print(f"SYNC FAILED: {e}", file=sys.stderr)
        return 1
    note = "" if fit.rate_fitted else f"  (fixed: flashes span under {RATE_MIN_SPAN_MS / 1000:.0f} s)"
    print(f"video_ms = a + b * log_ms\n  a {fit.a_ms:.1f} ms\n  b {fit.b:.6f}{note}")
    print(f"  residual median {fit.residual_median_ms:.1f} ms, max {fit.residual_max_ms:.1f} ms")
    print(f"  flashes: logged {fit.n_logged}, found {fit.n_found}, matched {fit.n_matched}")
    print(f"  unmatched logged (log ms): {fit.unmatched_logged_ms}")
    print(f"  unmatched in video (video ms): {fit.unmatched_video_ms}")
    if args.out:
        Path(args.out).write_text(json.dumps(asdict(fit), indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
