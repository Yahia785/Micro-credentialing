"""Completeness check of calibration-lab recordings. No gaze analysis.

    python check_calib_lab.py <folder>
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

OFFSCREEN = ("second_screen", "phone_desk", "above")
STAGES = ("grid", "compose", "keyboard", "offscreen")


def expected_items(proto: str) -> dict[str, int]:
    n = {"grid": 9, "keyboard": 1}
    if proto == "B":
        n["compose"] = 1
    if proto == "R":
        n["offscreen"] = 3
    return n


def load(path: Path) -> list[dict]:
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass          # a cut-off last line shows up as missing events
    return out


def parse(records: list[dict], order: str) -> tuple[dict, list[str]]:
    """({proto: {"start": t, "end": t, "items": [...]}}, problems)."""
    segs: dict = {}
    problems: list[str] = []
    current = item = None
    last_t = float("-inf")

    def close_item() -> None:
        nonlocal item
        if item and item["end"] is None:
            problems.append(f"{current} {item['name']}: no end")
        item = None

    for r in (r for r in records if r.get("type") == "cal"):
        proto, stage, event, t = r["proto"], r["stage"], r["event"], r["t"]
        if t < last_t:
            problems.append(f"{proto} {stage} {event}: time goes backwards")
        last_t = t
        if stage == "segment":
            close_item()
            if event == "start":
                if current:
                    problems.append(f"{current}: no segment end")
                if proto in segs:
                    problems.append(f"{proto}: segment started twice")
                segs[proto] = {"start": t, "end": None, "items": []}
                current = proto
            elif current == proto:
                segs[proto]["end"] = t
                current = None
            else:
                problems.append(f"{proto}: segment end without start")
            continue
        if proto != current:
            problems.append(f"{proto} {stage} {event}: outside its segment")
            continue
        key = (stage, r.get("pos"), r.get("target"))
        name = f"{stage} {r.get('pos') or r.get('target') or ''}".strip()
        if event == "start":
            close_item()
            if any(i["key"] == key for i in segs[proto]["items"]):
                problems.append(f"{proto} {name}: started twice")
            item = {"key": key, "name": name, "stage": stage, "pos": r.get("pos"), "start": t,
                    "first_key": None, "end": None, "extra": r}
            segs[proto]["items"].append(item)
        elif not item or item["key"] != key or item["end"] is not None:
            problems.append(f"{proto} {name}: {event} without start")
        elif event == "restart":
            item["start"], item["first_key"] = t, None
        elif event == "first_key":
            item["first_key"] = t
        else:
            item["end"], item["extra"] = t, r
    close_item()
    if current:
        problems.append(f"{current}: no segment end")

    if list(segs) != list(order):
        problems.append(f"segments found {''.join(segs) or 'none'}, header order {order}")
    for proto in order:
        items = segs.get(proto, {}).get("items", [])
        want = expected_items(proto)
        for stage, n in want.items():
            got = sum(i["stage"] == stage for i in items)
            if got != n:
                problems.append(f"{proto} {stage}: {got} of {n} items")
        found = [i["stage"] for i in items]
        planned = [s for s in STAGES for _ in range(want.get(s, 0))]
        if len(found) == len(planned) and found != planned:
            problems.append(f"{proto}: stages out of order")
        if any(i["key"][2] not in OFFSCREEN for i in items if i["stage"] == "offscreen"):
            problems.append(f"{proto} offscreen: unknown target")
    return segs, problems


def frame_counts(frames: list[dict], windows: list[tuple[float, float]]) -> tuple[int, int]:
    """(frames with a face, frames with tracking lost) inside the windows."""
    inside = [f for f in frames if any(a <= f["t"] <= b for a, b in windows)]
    lost = sum(bool(f["lost"]) for f in inside)
    return len(inside) - lost, lost


def first_key_delay(i: dict) -> str:
    return "-" if i["first_key"] is None else f"{i['first_key'] - i['start']:.0f} ms"


def report_typed(items: list[dict]) -> None:
    ended = [i for i in items if i["end"] is not None]
    grid = sorted((i for i in ended if i["stage"] == "grid"), key=lambda i: i["pos"])
    # protocol 1 typed words (target "word", word_len); protocol 2 types code lines (text_len)
    label = "words" if any(i["extra"].get("target") == "word" for i in grid) else "code lines"
    print(f"    {label}: {sum(bool(i['extra'].get('correct')) for i in grid)} correct, "
          f"{sum(bool(i['extra'].get('timed_out')) for i in grid)} timed out")
    for i in grid:
        length = i["extra"].get("text_len", i["extra"].get("word_len"))
        print(f"      pos {i['pos']}  len {length}  correct {'yes' if i['extra'].get('correct') else 'no'}  "
              f"first_key {first_key_delay(i)}")
    for i in ended:
        if i["stage"] == "compose":
            print(f"    compose: typed_len {i['extra'].get('typed_len')}, "
                  f"timed out {'yes' if i['extra'].get('timed_out') else 'no'}, "
                  f"duration {(i['end'] - i['start']) / 1000:.1f} s, first_key {first_key_delay(i)}")


def report(path: Path, records: list[dict]) -> None:
    header = records[0]
    summary = next((r for r in records if r.get("type") == "summary"), {})
    frames = [r for r in records if r.get("type") == "frame"]
    exits = sum(r.get("type") == "fs" and r.get("state") == "exit" for r in records)
    order = header.get("order", "")
    segs, problems = parse(records, order)
    if not summary:
        problems.append("no summary line")
    elif summary.get("lab_complete") is not True:
        problems.append("lab not completed")
    print(f"\n{path.name}")
    print(f"  order {order}  seed {header.get('seed')}  duration {summary.get('durationS', '-')} s  "
          f"fullscreen {'yes' if header.get('fullscreen') else 'NO'}  fullscreen exits {exits}")
    for proto, seg in segs.items():
        whole = [(seg["start"], seg["end"])] if seg["end"] is not None else []
        face, lost = frame_counts(frames, whole)
        print(f"  {proto} segment: start yes, end {'yes' if whole else 'NO'}, face {face}, lost {lost}")
        for stage in STAGES:
            items = [i for i in seg["items"] if i["stage"] == stage]
            if not items:
                continue
            ended = [i for i in items if i["end"] is not None]
            face, lost = frame_counts(frames, [(i["start"], i["end"]) for i in ended])
            print(f"    {stage:9} start {len(items)}, end {len(ended)}, face {face}, lost {lost}")
        if proto == "B":
            report_typed(seg["items"])
    print("  problems:" + ("" if problems else " none"))
    for p in problems:
        print(f"    - {p}")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python check_calib_lab.py <folder>", file=sys.stderr)
        return 2
    found = 0
    for path in sorted(Path(argv[1]).glob("sidecar-*.jsonl")):
        records = load(path)
        if records and records[0].get("mode") == "calibration-lab":
            report(path, records)
            found += 1
    if not found:
        print(f"no calibration-lab sidecars in {argv[1]}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
