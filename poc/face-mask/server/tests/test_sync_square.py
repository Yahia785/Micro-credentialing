import json
from fractions import Fraction

import numpy as np
import pytest

from analyzer.sync_square import SyncError, align, fit_flashes, main

av = pytest.importorskip("av")   # only used to WRITE a webm with irregular timestamps

W, H = 320, 180
SQUARE = {"version": 1, "x": 4, "y": 4, "size": 13, "backing": {"x": 0, "y": 0, "size": 21}}
A, B = -250.0, 1.003             # video clock = A + B * log clock
FRAME_MS = 33.0


def make_session(tmp_path, flashes, seconds=50.0):
    rng = np.random.default_rng(1)
    drawn = [400.0]
    while drawn[-1] < seconds * 1000:
        drawn.append(drawn[-1] + rng.uniform(22, 45) + (90 if rng.random() < 0.02 else 0))
    logged = [next(s for s in drawn if s >= f) for f in flashes]
    dropped = set(rng.choice(len(drawn), 12, replace=False).tolist())
    dropped.add(drawn.index(logged[1]))              # the first ON frame of one flash is lost
    dropped.discard(0)

    video = tmp_path / "masked-x.webm"
    pts_list = []
    with av.open(str(video), "w") as c:
        stream = c.add_stream("libvpx", rate=30)
        stream.width, stream.height, stream.pix_fmt = W, H, "yuv420p"
        stream.codec_context.time_base = Fraction(1, 1000)
        for i, s in enumerate(drawn):
            if i in dropped:
                continue
            img = np.full((H, W, 3), 120, np.uint8)
            img[:21, :21] = 0
            if any(f <= s < f + 300 for f in logged):
                img[4:17, 4:17] = 255
            frame = av.VideoFrame.from_ndarray(img, format="bgr24")
            frame.pts, frame.time_base = round(A + B * s), Fraction(1, 1000)
            pts_list.append(frame.pts)
            c.mux(stream.encode(frame))
        c.mux(stream.encode())

    sidecar = tmp_path / "sidecar-x.jsonl"
    lines = [{"type": "header", "width": W, "syncSquare": SQUARE}]
    lines += [{"type": "sync", "t": round(t, 1), "t_off": t + 300, "reason": "timer"} for t in logged]
    sidecar.write_text("".join(json.dumps(r) + "\n" for r in lines), encoding="utf-8")
    return video, sidecar, pts_list[0]


def test_recovers_offset_and_rate(tmp_path):
    video, sidecar, first_pts = make_session(tmp_path, [3000, 5300, 10000, 17000, 20000, 30000, 33500, 40000, 47000])
    fit = align(video, sidecar)
    true_a = A - first_pts                            # OpenCV counts from the first frame
    assert fit.rate_fitted
    assert abs(fit.a_ms - true_a) <= FRAME_MS
    assert abs(fit.b - B) < 0.001
    for t in (1000, 25000, 49000):
        assert abs(fit.to_video_ms(t) - (true_a + B * t)) <= FRAME_MS
        assert fit.to_log_ms(fit.to_video_ms(t)) == pytest.approx(t)
    assert fit.n_logged == fit.n_found == 9
    assert fit.n_matched >= 8


def test_extra_and_missing_flashes_are_reported():
    logged = [3000, 10000, 20000, 33000, 40000]
    found = [t - 200 for t in logged if t != 20000] + [27000]
    fit = fit_flashes(logged, found)
    assert fit.a_ms == pytest.approx(-200)
    assert fit.unmatched_logged_ms == [20000] and fit.unmatched_video_ms == [27000]


def test_outlier_is_rejected():
    logged = [3000, 10000, 20000, 33000, 40000]
    found = [t - 200 for t in logged]
    found[2] += 150
    fit = fit_flashes(logged, found)
    assert fit.n_matched == 4 and fit.b == pytest.approx(1) and fit.residual_max_ms < 1


def test_too_few_flashes_fails(tmp_path, capsys):
    video, sidecar, _ = make_session(tmp_path, [3000, 8000], seconds=10)
    with pytest.raises(SyncError, match="fewer than 3"):
        align(video, sidecar)
    assert main([str(video), str(sidecar)]) != 0
    assert "fewer than 3" in capsys.readouterr().err


def test_recording_without_the_square_fails(tmp_path):
    sidecar = tmp_path / "sidecar-old.jsonl"
    sidecar.write_text(json.dumps({"type": "header", "width": W}) + "\n", encoding="utf-8")
    with pytest.raises(SyncError, match="no syncSquare"):
        align(tmp_path / "none.webm", sidecar)
