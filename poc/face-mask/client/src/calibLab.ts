// Calibration lab: pure plan, layout and sequencing logic (no DOM). The screen and sound are in calibLabUi.ts.

export const LAB_PROTOCOL_VERSION = 2;
/** Raise when CODE_TEMPLATES or CODE_NAMES change. */
export const TEMPLATE_LIST_VERSION = 1;
export const LAB_ORDERS = ["ABR", "BAR", "A", "B", "R"] as const;
export type LabOrder = (typeof LAB_ORDERS)[number];
export type Proto = "A" | "B" | "R";

export const DOT_MS = 2000;
export const KEYBOARD_MS = 3000;
export const OFFSCREEN_MS = 3000;
export const MESSAGE_MS = 3000;
export const CODE_TIMEOUT_MS = 20_000;
export const COMPOSE_TIMEOUT_MS = 45_000;
export const COMPOSE_PROMPT =
  "In any programming language, write only the first line of a for loop that counts from 0 to 9, for example the part with the condition. One line only.";

export const NEXT_TEXT: Record<Proto, string> = {
  A: "Next: dots",
  B: "Next: typing code",
  R: "Next: reference looks",
};

export const OFFSCREEN_CUES = [
  { target: "second_screen", text: "Look at your second screen" },
  { target: "phone_desk", text: "Look at your phone on the desk" },
  { target: "above", text: "Look above your screen" },
] as const;

export type Stage = "grid" | "compose" | "keyboard" | "offscreen";
export type Target = "dot" | "code" | "kbd" | "second_screen" | "phone_desk" | "above" | null;

export interface Item {
  stage: Stage;
  pos: number | null;
  target: Target;
  /** Fixed duration, or the timeout for typed items. */
  ms: number;
  /** The code line to type (never logged) or the centre text. */
  text: string;
}

export interface SegmentPlan {
  proto: Proto;
  items: Item[];
}

// ---- randomness ----------------------------------------------------------------------

/** mulberry32: returns numbers in [0, 1). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(xs: readonly T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Each draw has its own stream, so a segment is the same whatever the segment order. */
function stream(seed: number, name: string): () => number {
  let h = 2166136261 ^ (seed >>> 0);
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return prng(h >>> 0);
}

export const POSITIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

// ---- code lines ---------------------------------------------------------------------------

export const MAX_LINE = 16;
export const CODE_NAMES = [
  "count", "total", "sum", "idx", "value", "temp", "len", "num", "max", "min",
  "pos", "val", "key", "res", "tmp", "size", "item", "node", "step", "sub",
  "left", "right", "high", "low", "mid", "avg", "age", "row", "col", "n",
];
export const CODE_TEMPLATES: ((name: string, num: number) => string)[] = [
  (n, k) => `int ${n} = ${k};`,
  (n) => `${n}++;`,
  (n, k) => `if (${n} > ${k})`,
  (n) => `return ${n};`,
  (n, k) => `${n}[i] = ${k};`,
  (n, k) => `while (${n} < ${k})`,
  (n, k) => `${n} = ${n} + ${k};`,
];

/** Distinct lines of at most MAX_LINE characters; every template is used before one repeats. */
export function codeLines(count: number, rand: () => number): string[] {
  const templates: typeof CODE_TEMPLATES = [];
  while (templates.length < count) templates.push(...shuffle(CODE_TEMPLATES, rand));
  const lines = new Set<string>();
  for (const template of shuffle(templates.slice(0, count), rand)) {
    for (;;) {
      const num = Math.floor(rand() * 100);
      const line = template(CODE_NAMES[Math.floor(rand() * CODE_NAMES.length)], num);
      if (line.length <= MAX_LINE && !lines.has(line)) {
        lines.add(line);
        break;
      }
    }
  }
  return [...lines];
}

export function buildSegment(proto: Proto, seed: number): SegmentPlan {
  const positions = shuffle(POSITIONS, stream(seed, `${proto}:positions`));
  const keyboard: Item = { stage: "keyboard", pos: null, target: "kbd", ms: KEYBOARD_MS, text: "Look at your keyboard" };
  if (proto === "B") {
    const lines = codeLines(positions.length, stream(seed, "B:lines"));
    return {
      proto,
      items: [
        ...positions.map((pos, i): Item => ({ stage: "grid", pos, target: "code", ms: CODE_TIMEOUT_MS, text: lines[i] })),
        { stage: "compose", pos: null, target: null, ms: COMPOSE_TIMEOUT_MS, text: COMPOSE_PROMPT },
        keyboard,
      ],
    };
  }
  const items: Item[] = [...positions.map((pos): Item => ({ stage: "grid", pos, target: "dot", ms: DOT_MS, text: "" })), keyboard];
  if (proto === "R") {
    for (const c of shuffle(OFFSCREEN_CUES, stream(seed, "R:cues"))) {
      items.push({ stage: "offscreen", pos: null, target: c.target, ms: OFFSCREEN_MS, text: c.text });
    }
  }
  return { proto, items };
}

export function buildPlan(order: LabOrder, seed: number): SegmentPlan[] {
  return [...order].map((p) => buildSegment(p as Proto, seed));
}

// ---- layout (viewport CSS pixels) -----------------------------------------------------

export interface Box {
  left: number;
  top: number;
  w: number;
  h: number;
}

const XS = [3, 50, 97];
const YS = [4, 50, 96];
export const column = (pos: number) => (pos - 1) % 3;
export const row = (pos: number) => Math.floor((pos - 1) / 3);

export function gridPoint(pos: number, vw: number, vh: number): { x: number; y: number } {
  return { x: (XS[column(pos)] / 100) * vw, y: (YS[row(pos)] / 100) * vh };
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));

function alignX(pos: number, vw: number, vh: number, w: number): number {
  const { x } = gridPoint(pos, vw, vh);
  const c = column(pos);
  return clamp(c === 0 ? x : c === 2 ? x - w : x - w / 2, vw - w);
}

/** Left-aligned in the left column, right-aligned in the right column, centred in the middle. */
export function wordBox(pos: number, vw: number, vh: number, w: number, h: number): Box {
  return { left: alignX(pos, vw, vh, w), top: clamp(gridPoint(pos, vw, vh).y - h / 2, vh - h), w, h };
}

/** Under the word, or above it in the bottom row. */
export function echoBox(pos: number, vw: number, vh: number, word: Box, w: number, h: number, gap = 4): Box {
  const top = row(pos) === 2 ? word.top - h - gap : word.top + word.h + gap;
  return { left: alignX(pos, vw, vh, w), top: clamp(top, vh - h), w, h };
}

const squash = (s: string) => s.replace(/ +/g, " ").trim();
export const lineMatches = (typed: string, line: string) => squash(typed) === squash(line);

// ---- typed items --------------------------------------------------------------------------

/** A code line ends when it matches; the compose answer ends on Enter and is not checked. Both can time out. */
export function typedActivity(item: Pick<Item, "stage" | "ms" | "text">, value: () => string) {
  const compose = item.stage === "compose";
  let over = false;
  let timer: ReturnType<typeof setTimeout>;
  let finish: (timedOut: boolean) => void = () => {};
  const cancel = () => {
    over = true;
    clearTimeout(timer);
  };
  const done = new Promise<Record<string, unknown>>((resolve) => {
    finish = (timedOut) => {
      if (over) return;
      cancel();
      resolve(
        compose
          ? { typed_len: value().length, timed_out: timedOut }
          : { text_len: item.text.length, correct: lineMatches(value(), item.text), timed_out: timedOut },
      );
    };
    timer = setTimeout(() => finish(true), item.ms);
  });
  return {
    done,
    cancel,
    key(key: string): void {
      if (compose && key === "Enter" && value().trim() !== "") finish(false);
    },
    input(): void {
      if (!compose && lineMatches(value(), item.text)) finish(false);
    },
  };
}

// ---- log lines --------------------------------------------------------------------------

export type CalEvent = "start" | "first_key" | "end" | "restart";
export type LabLine = { type: "cal" | "fs"; t: number } & Record<string, unknown>;

export function segmentLine(t: number, proto: Proto, event: "start" | "end"): LabLine {
  return { type: "cal", t, proto, stage: "segment", event };
}

export function calLine(
  t: number,
  proto: Proto,
  item: Pick<Item, "stage" | "pos" | "target">,
  event: CalEvent,
  at: { x: number | null; y: number | null },
  extra: Record<string, unknown> = {},
): LabLine {
  const px = (v: number | null) => (v === null ? null : Math.round(v));
  return { type: "cal", t, proto, stage: item.stage, event, pos: item.pos, target: item.target, x_px: px(at.x), y_px: px(at.y), ...extra };
}

// ---- sequencing ---------------------------------------------------------------------------

export interface Activity<T> {
  done: Promise<T>;
  cancel(): void;
}

export interface ItemActivity extends Activity<Record<string, unknown>> {
  /** Centre of the dot, code line or prompt; null when there is nothing to look at on screen. */
  x: number | null;
  y: number | null;
}

export interface LabHost {
  now(): number;
  log(line: LabLine): void;
  message(proto: Proto, text: string): Activity<unknown>;
  /** `done` resolves with the extra fields of the end line. */
  item(proto: Proto, item: Item, onFirstKey: () => void): ItemActivity;
  /** Show or hide the "Return to fullscreen" screen. */
  paused(on: boolean): void;
}

const STOPPED = Symbol("stopped");

export class LabRunner {
  private lost = false;
  private aborted = false;
  private interrupt: (() => void) | null = null;
  private resume: (() => void) | null = null;

  constructor(
    private plan: SegmentPlan[],
    private host: LabHost,
  ) {}

  fullscreenExit(): void {
    if (this.lost) return;
    this.lost = true;
    this.host.log({ type: "fs", t: this.host.now(), state: "exit" });
    this.interrupt?.();
    this.host.paused(true);
  }

  fullscreenEnter(): void {
    if (!this.lost) return;
    this.lost = false;
    this.host.log({ type: "fs", t: this.host.now(), state: "enter" });
    this.host.paused(false);
    this.resume?.();
  }

  abort(): void {
    this.aborted = true;
    this.interrupt?.();
    this.resume?.();
  }

  /** Runs one activity; after a fullscreen exit it is started again from its beginning. */
  private async guarded<T>(make: (again: boolean) => Activity<T>): Promise<T | typeof STOPPED> {
    let again = false;
    for (;;) {
      while (this.lost && !this.aborted) await new Promise<void>((r) => (this.resume = r));
      if (this.aborted) return STOPPED;
      const stopped = new Promise<typeof STOPPED>((r) => (this.interrupt = () => r(STOPPED)));
      const a = make(again);
      again = true;
      const result = await Promise.race([a.done, stopped]);
      this.interrupt = null;
      if (result !== STOPPED) return result;
      a.cancel();
    }
  }

  /** True when every segment ran to its end. */
  async run(): Promise<boolean> {
    const { host } = this;
    for (const { proto, items } of this.plan) {
      if ((await this.guarded(() => host.message(proto, NEXT_TEXT[proto]))) === STOPPED) return false;
      host.log(segmentLine(host.now(), proto, "start"));
      for (const item of items) {
        let at: { x: number | null; y: number | null } = { x: null, y: null };
        const extra = await this.guarded((again) => {
          let keyed = false;
          const a = host.item(proto, item, () => {
            if (keyed) return;
            keyed = true;
            host.log(calLine(host.now(), proto, item, "first_key", at));
          });
          at = { x: a.x, y: a.y };
          host.log(calLine(host.now(), proto, item, again ? "restart" : "start", at));
          return a;
        });
        if (extra === STOPPED) return false;
        host.log(calLine(host.now(), proto, item, "end", at, extra));
      }
      host.log(segmentLine(host.now(), proto, "end"));
    }
    return true;
  }
}
