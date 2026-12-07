// Sync square: flash timing (pure) and drawing. The video is aligned to the sidecar from these flashes alone.

export const SYNC_VERSION = 1;
export const FLASH_MS = 300;
export const TIMER_MS = 10_000;
export const SKIP_MS = 1000;
/** Shortest dark time between two flashes, so each one has its own rising edge. */
export const GAP_MS = 100;

export type SyncReason = "timer" | "cal" | "cue";

export interface SyncLine {
  type: "sync";
  t: number;
  t_off: number | null;
  reason: SyncReason;
}

const round = (v: number) => Math.round(v * 10) / 10;

export function syncLine(t: number, tOff: number | null, reason: SyncReason): SyncLine {
  return { type: "sync", t: round(t), t_off: tOff === null ? null : round(tOff), reason };
}

export class SyncScheduler {
  private on: { t: number; reason: SyncReason } | null = null;
  private pending: SyncReason | null = null;
  private lastStart = -Infinity;
  private lastOff = -Infinity;
  private slot = TIMER_MS;
  private expected: number[] = [];

  constructor(private emit: (line: SyncLine) => void) {}

  /** Flash from the next frame drawn. */
  trigger(reason: "cal" | "cue"): void {
    this.pending = reason;
  }

  /** A flash known to be coming at session time t, so a timer flash just before it is skipped. */
  expect(t: number): void {
    this.expected.push(t);
  }

  /** Call once per drawn frame with that frame's time; true = draw the square ON. */
  frame(t: number): boolean {
    if (t >= this.slot) {
      while (this.slot <= t) this.slot += TIMER_MS;
      const near = this.expected.some((e) => e > t - GAP_MS && e - t < SKIP_MS);
      if (!this.pending && !near && t - this.lastStart >= SKIP_MS) this.pending = "timer";
    }
    if (this.on) {
      if (t - this.on.t < FLASH_MS) return true;
      this.emit(syncLine(this.on.t, t, this.on.reason));
      this.on = null;
      this.lastOff = t;
      return false;
    }
    if (!this.pending || t - this.lastOff < GAP_MS) return false;
    this.on = { t, reason: this.pending };
    this.lastStart = t;
    this.pending = null;
    return true;
  }

  /** At stop: a flash still ON is logged without an off time. */
  finish(): void {
    if (this.on) this.emit(syncLine(this.on.t, null, this.on.reason));
    this.on = null;
  }
}

/** White square of 4% of the frame width on a larger black square in the top-left corner (video pixels). */
export function syncGeometry(width: number) {
  const size = Math.round(width * 0.04);
  const pad = Math.ceil(size * 0.25);
  return { version: SYNC_VERSION, x: pad, y: pad, size, backing: { x: 0, y: 0, size: size + 2 * pad } };
}

export function drawSyncSquare(ctx: CanvasRenderingContext2D, width: number, on: boolean): void {
  const g = syncGeometry(width);
  ctx.fillStyle = "#000";
  ctx.fillRect(g.backing.x, g.backing.y, g.backing.size, g.backing.size);
  if (!on) return;
  ctx.fillStyle = "#fff";
  ctx.fillRect(g.x, g.y, g.size, g.size);
}
