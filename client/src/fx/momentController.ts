/**
 * Framework-free controller for temporary FOUR, SIX, and WICKET hero moment overlays.
 * Owns its single active timeout outside React effects so commentary updates or new balls never cancel it.
 */
import type { MomentKind } from '../feed/moment';

export const MOMENT_DURATIONS_MS: Record<MomentKind, number> = {
  six: 2600,
  four: 1600,
  wicket: 1800
};

export type MomentState =
  | { status: 'idle' }
  | { status: 'showing'; kind: MomentKind; startedAt: number; endsAt: number };

export interface MomentTimers {
  setTimeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
}

export interface MomentControllerOptions {
  timers?: MomentTimers;
  now?: () => number;
  isHidden?: () => boolean;
}

const DEFAULT_TIMERS: MomentTimers = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id)
};

export class MomentController {
  private readonly timers: MomentTimers;
  private readonly now: () => number;
  private readonly isHidden: () => boolean;
  private state: MomentState = { status: 'idle' };
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private readonly listeners = new Set<(state: MomentState) => void>();

  constructor(options: MomentControllerOptions = {}) {
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.now = options.now ?? (() => Date.now());
    this.isHidden = options.isHidden ?? (() => false);
  }

  getState(): MomentState {
    if (this.state.status === 'showing' && this.now() >= this.state.endsAt) {
      this.clearTimer();
      this.state = { status: 'idle' };
    }
    return this.state;
  }

  subscribe(listener: (state: MomentState) => void): () => void {
    if (this.destroyed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  trigger(kind: MomentKind): boolean {
    if (this.destroyed || this.isHidden()) {
      return false;
    }

    this.clearTimer();
    const duration = MOMENT_DURATIONS_MS[kind];
    const startedAt = this.now();
    const endsAt = startedAt + duration;

    this.state = { status: 'showing', kind, startedAt, endsAt };
    this.timerId = this.timers.setTimeout(() => {
      this.timerId = null;
      if (this.destroyed || this.state.status === 'idle') return;
      this.state = { status: 'idle' };
      this.emit();
    }, duration);

    this.emit();
    return true;
  }

  dismiss(): void {
    this.clearTimer();
    if (this.destroyed || this.state.status === 'idle') return;
    this.state = { status: 'idle' };
    this.emit();
  }

  destroy(): void {
    this.clearTimer();
    this.destroyed = true;
    this.state = { status: 'idle' };
    this.listeners.clear();
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      this.timers.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private emit(): void {
    if (this.destroyed) return;
    const snap = this.state;
    for (const listener of Array.from(this.listeners)) {
      listener(snap);
    }
  }
}
