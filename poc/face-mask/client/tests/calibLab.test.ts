import { describe, expect, it, vi } from "vitest";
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
  lineMatches,
  typedActivity,
  CODE_NAMES,
  CODE_TEMPLATES,
  codeLines,
  COMPOSE_PROMPT,
  COMPOSE_TIMEOUT_MS,
  MAX_LINE,
  type Box,
  type LabHost,
  type LabLine,
} from "../src/calibLab";

describe("seed", () => {
  it("same seed gives the same orders and code lines", () => {
    expect(buildPlan("ABR", 123)).toEqual(buildPlan("ABR", 123));
    expect(buildPlan("ABR", 123)).not.toEqual(buildPlan("ABR", 124));
    const a = prng(7);
    const b = prng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it("a segment does not depend on the segment order", () => {
    expect(buildPlan("BAR", 5)[0]).toEqual(buildSegment("B", 5));
    expect(buildPlan("ABR", 5)[1]).toEqual(buildSegment("B", 5));
  });
  it("each segment has all 9 positions, distinct lines and the three cues", () => {
    const [a, b, r] = buildPlan("ABR", 99);
    for (const s of [a, b, r]) {
      expect(s.items.filter((i) => i.stage === "grid").map((i) => i.pos).sort()).toEqual(POSITIONS);
    }
    expect(new Set(b.items.filter((i) => i.target === "code").map((i) => i.text)).size).toBe(9);
    expect(r.items.slice(-3).map((i) => i.target).sort()).toEqual(["above", "phone_desk", "second_screen"]);
  });
});

// every line the templates can produce within the limit
const ALL_LINES = CODE_TEMPLATES.flatMap((t) => CODE_NAMES.flatMap((n) => Array.from({ length: 100 }, (_, k) => t(n, k)))).filter(
  (l) => l.length <= MAX_LINE,
);

describe("code lines", () => {
  it("at most 16 characters, no duplicates, every template used", () => {
    expect(new Set(CODE_NAMES).size).toBe(30);
    for (let seed = 0; seed < 500; seed++) {
      const lines = codeLines(9, prng(seed));
      expect(lines).toHaveLength(9);
      expect(new Set(lines).size).toBe(9);
      for (const l of lines) expect(ALL_LINES).toContain(l);
      for (const start of [/^int /, /\+\+;$/, /^if /, /^return /, /\[i\]/, /^while /, / \+ /]) {
        expect(lines.some((l) => start.test(l))).toBe(true);
      }
    }
  });
});

describe("layout", () => {
  const inside = (b: Box, vw: number, vh: number) => {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.top).toBeGreaterThanOrEqual(0);
    expect(b.left + b.w).toBeLessThanOrEqual(vw);
    expect(b.top + b.h).toBeLessThanOrEqual(vh);
  };
  it.each([[800, 600], [1920, 1080]])("dots, the longest line and its echo stay inside %i x %i", (vw, vh) => {
    // upper bounds: 1 em per character at 30 px (line) and 18 px (echo, up to 6 extra characters)
    const longest = Math.max(...ALL_LINES.map((l) => l.length));
    expect(longest).toBe(MAX_LINE);
    for (const pos of POSITIONS) {
      const p = gridPoint(pos, vw, vh);
      inside({ left: p.x - 18, top: p.y - 18, w: 36, h: 36 }, vw, vh);
      const word = wordBox(pos, vw, vh, longest * 30, 39);
      const echo = echoBox(pos, vw, vh, word, (longest + 6) * 18, 24);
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

it("line match collapses spaces, trims and keeps case", () => {
  expect(lineMatches("  int  sum   = 5; ", "int sum = 5;")).toBe(true);
  expect(lineMatches("Int sum = 5;", "int sum = 5;")).toBe(false);
  expect(lineMatches("int sum=5;", "int sum = 5;")).toBe(false);
  expect(lineMatches("int sum = 5", "int sum = 5;")).toBe(false);
});

describe("compose item", () => {
  const item = buildSegment("B", 1).items.find((i) => i.stage === "compose")!;
  const start = () => {
    vi.useFakeTimers();
    const box = { value: "" };
    let result: unknown = null;
    const a = typedActivity(item, () => box.value);
    void a.done.then((r) => (result = r));
    const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
    return { box, a, wait, result: () => result };
  };

  it("has the question and a 45 s timeout", () => {
    expect(item.text).toBe(COMPOSE_PROMPT);
    expect(item.ms).toBe(COMPOSE_TIMEOUT_MS);
    expect(COMPOSE_TIMEOUT_MS).toBe(45_000);
  });
  it("Enter finishes; typing alone does not", async () => {
    const c = start();
    c.box.value = "for (;;)";
    c.a.input();
    await c.wait();
    expect(c.result()).toBeNull();
    c.a.key("Enter");
    await c.wait();
    expect(c.result()).toEqual({ typed_len: 8, timed_out: false });
    vi.useRealTimers();
  });
  it("an empty answer is ignored and times out", async () => {
    const c = start();
    c.box.value = "   ";
    c.a.key("Enter");
    await c.wait(44_999);
    expect(c.result()).toBeNull();
    await c.wait(1);
    expect(c.result()).toEqual({ typed_len: 3, timed_out: true });
    vi.useRealTimers();
  });
});

it("cal line format", () => {
  const line = calLine(10, "B", { stage: "grid", pos: 3, target: "code" }, "end", { x: 100.4, y: 20.6 }, { text_len: 6, correct: true, timed_out: false });
  expect(line).toEqual({
    type: "cal", t: 10, proto: "B", stage: "grid", event: "end", pos: 3, target: "code", x_px: 100, y_px: 21,
    text_len: 6, correct: true, timed_out: false,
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
    void new LabRunner(buildPlan("ABR", 1), f.host).run().then((c) => (complete = c));
    for (let i = 0; i < 100 && complete === null; i++) await f.step();
    expect(complete).toBe(true);
    expect(f.lines.filter((l) => l.stage === "segment").map((l) => `${l.proto} ${l.event}`)).toEqual([
      "A start", "A end", "B start", "B end", "R start", "R end",
    ]);
    expect(f.lines.filter((l) => l.event === "end" && l.stage !== "segment")).toHaveLength(10 + 11 + 13);
  });

  it("a fullscreen exit restarts only the current stage", async () => {
    const f = fakeHost();
    const runner = new LabRunner(buildPlan("A", 1), f.host);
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
    const runner = new LabRunner(buildPlan("A", 1), f.host);
    const run = runner.run();
    runner.fullscreenExit();
    runner.abort();
    expect(await run).toBe(false);
  });
});
