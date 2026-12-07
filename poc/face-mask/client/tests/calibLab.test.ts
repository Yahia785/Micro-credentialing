import { describe, expect, it } from "vitest";
import words from "../src/words.json";
import {
  buildPlan,
  buildSegment,
  calLine,
  echoBox,
  gridPoint,
  LabRunner,
  POSITIONS,
  prng,
  wordBox,
  wordMatches,
  type Box,
  type LabHost,
  type LabLine,
} from "../src/calibLab";

describe("seed", () => {
  it("same seed gives the same orders and words", () => {
    expect(buildPlan("ABR", 123, words)).toEqual(buildPlan("ABR", 123, words));
    expect(buildPlan("ABR", 123, words)).not.toEqual(buildPlan("ABR", 124, words));
    const a = prng(7);
    const b = prng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it("a segment does not depend on the segment order", () => {
    expect(buildPlan("BAR", 5, words)[0]).toEqual(buildSegment("B", 5, words));
    expect(buildPlan("ABR", 5, words)[1]).toEqual(buildSegment("B", 5, words));
  });
  it("each segment has all 9 positions, distinct words and the three cues", () => {
    const [a, b, r] = buildPlan("ABR", 99, words);
    for (const s of [a, b, r]) {
      expect(s.items.filter((i) => i.stage === "grid").map((i) => i.pos).sort()).toEqual(POSITIONS);
    }
    expect(new Set(b.items.filter((i) => i.target === "word").map((i) => i.text)).size).toBe(9);
    expect(r.items.slice(-3).map((i) => i.target).sort()).toEqual(["above", "phone_desk", "second_screen"]);
  });
});

describe("word list", () => {
  it("about 200 lowercase words of 5 to 10 letters without duplicates", () => {
    expect(words.length).toBeGreaterThanOrEqual(200);
    for (const w of words) expect(w).toMatch(/^[a-z]{5,10}$/);
    expect(new Set(words).size).toBe(words.length);
  });
});

describe("layout", () => {
  const inside = (b: Box, vw: number, vh: number) => {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.top).toBeGreaterThanOrEqual(0);
    expect(b.left + b.w).toBeLessThanOrEqual(vw);
    expect(b.top + b.h).toBeLessThanOrEqual(vh);
  };
  it.each([[800, 600], [1920, 1080]])("dots, words and echoes stay inside %i x %i", (vw, vh) => {
    for (const pos of POSITIONS) {
      const p = gridPoint(pos, vw, vh);
      inside({ left: p.x - 18, top: p.y - 18, w: 36, h: 36 }, vw, vh);
      const word = wordBox(pos, vw, vh, 220, 39);
      const echo = echoBox(pos, vw, vh, word, 260, 24);
      inside(word, vw, vh);
      inside(echo, vw, vh);
      if (pos >= 7) expect(echo.top + echo.h).toBeLessThanOrEqual(word.top);
      else expect(echo.top).toBeGreaterThanOrEqual(word.top + word.h);
    }
  });
  it("aligns by column", () => {
    expect(wordBox(1, 1000, 600, 100, 40).left).toBe(30);
    expect(wordBox(2, 1000, 600, 100, 40).left).toBe(450);
    expect(wordBox(3, 1000, 600, 100, 40).left).toBe(870);
  });
});

it("word match ignores case and outer spaces only", () => {
  expect(wordMatches("Garden", "garden")).toBe(true);
  expect(wordMatches("garden ", "garden")).toBe(true);
  expect(wordMatches("garde", "garden")).toBe(false);
  expect(wordMatches("gardens", "garden")).toBe(false);
});

it("cal line format", () => {
  const line = calLine(10, "B", { stage: "grid", pos: 3, target: "word" }, "end", { x: 100.4, y: 20.6 }, { word_len: 6, correct: true, timed_out: false });
  expect(line).toEqual({
    type: "cal", t: 10, proto: "B", stage: "grid", event: "end", pos: 3, target: "word", x_px: 100, y_px: 21,
    word_len: 6, correct: true, timed_out: false,
  });
});

// A host whose activities finish only when the test says so.
function fakeHost() {
  const lines: LabLine[] = [];
  const shown: string[] = [];
  let finish: () => void = () => {};
  let t = 0;
  const activity = (name: string) => {
    shown.push(name);
    const done = new Promise<Record<string, unknown>>((r) => (finish = () => r({})));
    return { done, cancel: () => {} };
  };
  const host: LabHost = {
    now: () => ++t,
    log: (l) => lines.push(l),
    message: (p) => activity(`msg ${p}`),
    item: (p, i) => ({ ...activity(`${p} ${i.stage} ${i.pos ?? i.target}`), x: 1, y: 2 }),
    paused: () => {},
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const step = async () => {
    finish();
    await tick();
  };
  return { host, lines, shown, step, tick };
}

describe("runner", () => {
  it("ABR writes the segment lines in order", async () => {
    const f = fakeHost();
    let complete: boolean | null = null;
    void new LabRunner(buildPlan("ABR", 1, words), f.host).run().then((c) => (complete = c));
    for (let i = 0; i < 100 && complete === null; i++) await f.step();
    expect(complete).toBe(true);
    expect(f.lines.filter((l) => l.stage === "segment").map((l) => `${l.proto} ${l.event}`)).toEqual([
      "A start", "A end", "B start", "B end", "R start", "R end",
    ]);
    expect(f.lines.filter((l) => l.event === "end" && l.stage !== "segment")).toHaveLength(10 + 11 + 13);
  });

  it("a fullscreen exit restarts only the current stage", async () => {
    const f = fakeHost();
    const runner = new LabRunner(buildPlan("A", 1, words), f.host);
    let complete: boolean | null = null;
    void runner.run().then((c) => (complete = c));
    await f.tick();
    await f.step(); // message
    await f.step(); // first dot
    const current = f.shown[f.shown.length - 1];
    runner.fullscreenExit();
    await f.tick();
    const n = f.shown.length;
    await f.step();
    expect(f.shown).toHaveLength(n); // paused
    runner.fullscreenEnter();
    await f.tick();
    expect(f.shown.slice(n)).toEqual([current]);
    for (let i = 0; i < 30 && complete === null; i++) await f.step();
    expect(complete).toBe(true);
    expect(f.lines.filter((l) => l.type === "fs").map((l) => l.state)).toEqual(["exit", "enter"]);
    const restarts = f.lines.filter((l) => l.event === "restart");
    expect(restarts).toHaveLength(1);
    expect(f.lines.filter((l) => l.event === "start" && l.stage === "grid")).toHaveLength(9);
    expect(f.lines.filter((l) => l.event === "end" && l.stage === "grid" && l.pos === restarts[0].pos)).toHaveLength(1);
    expect(f.lines.filter((l) => l.stage === "segment")).toHaveLength(2);
  });

  it("abort while paused ends the run as incomplete", async () => {
    const f = fakeHost();
    const runner = new LabRunner(buildPlan("A", 1, words), f.host);
    const run = runner.run();
    runner.fullscreenExit();
    runner.abort();
    expect(await run).toBe(false);
  });
});
