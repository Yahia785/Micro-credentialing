// Calibration lab screen, sound, typing input and fullscreen. Pure logic is in calibLab.ts.
import {
  echoBox,
  gridPoint,
  MESSAGE_MS,
  wordBox,
  wordMatches,
  type Activity,
  type Item,
  type ItemActivity,
  type LabHost,
  type LabLine,
  type LabRunner,
  type Proto,
} from "./calibLab";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const SETTLE_MS = 500; // let the window reach its fullscreen size

export interface KeyHooks {
  down(e: KeyboardEvent): void;
  up(e: KeyboardEvent): void;
  blur(): void;
}

export class LabUi implements LabHost {
  private root = $("lab");
  private input = $<HTMLInputElement>("labInput");
  private audio: AudioContext | null = null;
  private typing = false;
  private onKey: ((e: KeyboardEvent) => void) | null = null;
  private onInput: (() => void) | null = null;
  private unbind = new AbortController();

  constructor(
    readonly now: () => number,
    readonly log: (line: LabLine) => void,
    private expectFlash: (inMs: number) => void,
    keys: KeyHooks,
  ) {
    const opt = { signal: this.unbind.signal };
    this.input.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Tab" || e.key === "Enter") e.preventDefault();
        keys.down(e);
        this.onKey?.(e);
      },
      opt,
    );
    this.input.addEventListener("keyup", (e) => keys.up(e), opt);
    this.input.addEventListener("input", () => this.onInput?.(), opt);
    this.input.addEventListener("paste", (e) => e.preventDefault(), opt);
    this.input.addEventListener(
      "blur",
      () => {
        keys.blur();
        setTimeout(() => this.focus(), 0);
      },
      opt,
    );
    this.root.addEventListener(
      "mousedown",
      (e) => {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        this.focus();
      },
      opt,
    );
  }

  /** Must be called from the Start click. Resolves to whether fullscreen was achieved. */
  async open(): Promise<boolean> {
    try {
      this.audio = new AudioContext();
      void this.audio.resume();
    } catch (e) {
      console.warn("beeps unavailable", e);
    }
    this.clear();
    $("labReturn").hidden = true;
    this.root.hidden = false;
    document.documentElement.classList.add("lab-on");
    await this.requestFullscreen();
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    return document.fullscreenElement !== null;
  }

  private async requestFullscreen(): Promise<void> {
    try {
      // The whole document, so the hidden video and the mask canvas stay rendered.
      await document.documentElement.requestFullscreen();
    } catch (e) {
      console.warn("fullscreen refused", e);
    }
  }

  watch(runner: LabRunner, fullscreen: boolean): void {
    const opt = { signal: this.unbind.signal };
    $("btnLabAbort").addEventListener("click", () => runner.abort(), opt);
    $("btnLabReturn").addEventListener("click", () => void this.requestFullscreen(), opt);
    if (!fullscreen) return;
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (!document.fullscreenElement) runner.fullscreenExit();
        else setTimeout(() => document.fullscreenElement && runner.fullscreenEnter(), SETTLE_MS);
      },
      opt,
    );
    if (!document.fullscreenElement) runner.fullscreenExit();
  }

  paused(on: boolean): void {
    $("labReturn").hidden = !on;
    if (on) {
      this.typing = false;
      this.input.blur();
      this.clear();
    }
  }

  private focus(): void {
    if (this.typing) this.input.focus({ preventScroll: true });
  }

  private clear(): void {
    for (const id of ["labText", "labDot", "labWord", "labEcho"]) $(id).hidden = true;
  }

  private text(s: string): HTMLElement {
    const el = $("labText");
    el.textContent = s;
    el.hidden = false;
    return el;
  }

  private beep(): void {
    const ctx = this.audio;
    if (!ctx) return;
    const at = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.35, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.17);
  }

  private timed<T>(ms: number, result: () => T): Activity<T> {
    this.expectFlash(ms);
    let timer = 0;
    const done = new Promise<T>((r) => (timer = window.setTimeout(() => r(result()), ms)));
    return { done, cancel: () => clearTimeout(timer) };
  }

  message(_proto: Proto, text: string): Activity<unknown> {
    this.typing = false;
    this.clear();
    this.text(text);
    this.beep();
    return this.timed(MESSAGE_MS, () => null);
  }

  item(proto: Proto, item: Item, onFirstKey: () => void): ItemActivity {
    this.clear();
    this.onKey = this.onInput = null;
    const typed = item.stage === "compose" || item.target === "word";
    this.typing = typed;
    // In B the input stays focused through the keyboard look, so the last key release is still seen.
    if (proto !== "B") this.input.blur();
    if (typed) return this.typedItem(item, onFirstKey);

    this.beep();
    if (item.stage === "grid") {
      const p = gridPoint(item.pos!, this.root.clientWidth, this.root.clientHeight);
      const dot = $("labDot");
      dot.style.left = `${p.x}px`;
      dot.style.top = `${p.y}px`;
      dot.hidden = false;
      return { ...this.timed(item.ms, () => ({})), x: p.x, y: p.y };
    }
    this.text(item.text);
    return { ...this.timed(item.ms, () => ({})), x: null, y: null };
  }

  private typedItem(item: Item, onFirstKey: () => void): ItemActivity {
    const compose = item.stage === "compose";
    const vw = this.root.clientWidth;
    const vh = this.root.clientHeight;
    const echo = $("labEcho");
    this.input.value = "";
    this.input.maxLength = compose ? 200 : item.text.length + 6;
    echo.textContent = "";
    echo.hidden = false;
    echo.style.whiteSpace = compose ? "pre-wrap" : "pre";
    echo.style.maxWidth = compose ? "80%" : "";

    let shown: HTMLElement;
    let place: () => void;
    if (compose) {
      shown = this.text(item.text);
      const r = shown.getBoundingClientRect();
      place = () => {
        echo.style.left = "0px";
        echo.style.left = `${(vw - echo.offsetWidth) / 2}px`;
        echo.style.top = `${r.bottom + 16}px`;
      };
    } else {
      shown = $("labWord");
      shown.style.left = "0px";
      shown.textContent = item.text;
      shown.hidden = false;
      const box = wordBox(item.pos!, vw, vh, shown.offsetWidth, shown.offsetHeight);
      shown.style.left = `${box.left}px`;
      shown.style.top = `${box.top}px`;
      place = () => {
        echo.style.left = "0px"; // measure away from the right edge, so the width is not squeezed
        const e = echoBox(item.pos!, vw, vh, box, echo.offsetWidth, echo.offsetHeight);
        echo.style.left = `${e.left}px`;
        echo.style.top = `${e.top}px`;
      };
    }
    place();
    const c = shown.getBoundingClientRect();
    this.focus();

    let timer = 0;
    const cancel = () => {
      clearTimeout(timer);
      this.onKey = this.onInput = null;
    };
    const done = new Promise<Record<string, unknown>>((resolve) => {
      const finish = (timedOut: boolean) => {
        cancel();
        const value = this.input.value;
        resolve(
          compose
            ? { typed_len: value.length, timed_out: timedOut }
            : { word_len: item.text.length, correct: wordMatches(value, item.text), timed_out: timedOut },
        );
      };
      timer = window.setTimeout(() => finish(true), item.ms);
      this.onKey = (e) => {
        if (!["Shift", "Control", "Alt", "Meta", "CapsLock", "Escape"].includes(e.key)) onFirstKey();
        if (compose && e.key === "Enter" && this.input.value.trim() !== "") finish(false);
      };
      this.onInput = () => {
        echo.textContent = this.input.value;
        place();
        if (!compose && wordMatches(this.input.value, item.text)) finish(false);
      };
    });
    return { done, cancel, x: c.left + c.width / 2, y: c.top + c.height / 2 };
  }

  saving(): void {
    this.typing = false;
    this.clear();
    $("labReturn").hidden = true;
    this.text("Saving...");
  }

  async close(): Promise<void> {
    this.unbind.abort();
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    document.documentElement.classList.remove("lab-on");
    this.root.hidden = true;
    void this.audio?.close();
  }
}
