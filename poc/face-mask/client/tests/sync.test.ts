import { describe, expect, it } from "vitest";
import { syncGeometry, syncLine, SyncScheduler, type SyncLine } from "../src/sync";

function run(until: number, at: (t: number, s: SyncScheduler) => void = () => {}) {
  const lines: SyncLine[] = [];
  const s = new SyncScheduler((l) => lines.push(l));
  for (let t = 0; t <= until; t += 50) {
    at(t, s);
    s.frame(t);
  }
  s.finish();
  return lines;
}
const starts = (lines: SyncLine[]) => lines.map((l) => [l.t, l.reason]);

describe("flash scheduling", () => {
  it("flashes every 10 s for 300 ms", () => {
    const lines = run(31_000);
    expect(starts(lines)).toEqual([[10_000, "timer"], [20_000, "timer"], [30_000, "timer"]]);
    expect(lines.map((l) => l.t_off)).toEqual([10_300, 20_300, 30_300]);
  });
  it("logs the time of the frame drawn, not of the request", () => {
    const lines: SyncLine[] = [];
    const s = new SyncScheduler((l) => lines.push(l));
    s.frame(0);
    s.trigger("cal");
    expect(s.frame(137)).toBe(true);
    expect(s.frame(300)).toBe(true);
    expect(s.frame(471)).toBe(false);
    expect(lines).toEqual([{ type: "sync", t: 137, t_off: 471, reason: "cal" }]);
  });
  it("flashes on cal and cue triggers", () => {
    const lines = run(5000, (t, s) => {
      if (t === 1000) s.trigger("cal");
      if (t === 3000) s.trigger("cue");
    });
    expect(starts(lines)).toEqual([[1000, "cal"], [3000, "cue"]]);
  });
  it("skips the timer flash less than 1 s after another flash", () => {
    expect(starts(run(11_000, (t, s) => t === 9500 && s.trigger("cal")))).toEqual([[9500, "cal"]]);
    expect(starts(run(11_000, (t, s) => t === 9000 && s.trigger("cal")))).toEqual([[9000, "cal"], [10_000, "timer"]]);
  });
  it("skips the timer flash less than 1 s before a known flash", () => {
    const lines = run(11_000, (t, s) => {
      if (t === 0) s.expect(10_600);
      if (t === 10_600) s.trigger("cue");
    });
    expect(starts(lines)).toEqual([[10_600, "cue"]]);
  });
  it("keeps a dark gap when a trigger arrives during a flash", () => {
    const lines = run(11_000, (t, s) => t === 10_100 && s.trigger("cal"));
    expect(starts(lines)).toEqual([[10_000, "timer"], [10_400, "cal"]]);
  });
  it("logs a flash cut off by stop without an off time", () => {
    expect(run(10_100)).toEqual([{ type: "sync", t: 10_000, t_off: null, reason: "timer" }]);
  });
});

it("sync line format", () => {
  expect(syncLine(1234.567, 1534.01, "cue")).toEqual({ type: "sync", t: 1234.6, t_off: 1534, reason: "cue" });
});

it("square size and position", () => {
  expect(syncGeometry(1280)).toEqual({ version: 1, x: 13, y: 13, size: 51, backing: { x: 0, y: 0, size: 77 } });
});
