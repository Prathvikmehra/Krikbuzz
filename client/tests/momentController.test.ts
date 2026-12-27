/**
 * Fake-timer unit tests for MomentController lifecycle guarantees, replacement, visibility, and cleanup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MomentController, MomentState } from '../src/fx/momentController';

describe('fx/MomentController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows six then auto-hides at 2600ms regardless of unrelated events', () => {
    const seen: MomentState[] = [];
    const ctrl = new MomentController();
    ctrl.subscribe((s) => seen.push(s));

    expect(ctrl.trigger('six')).toBe(true);
    expect(ctrl.getState()).toEqual({
      status: 'showing',
      kind: 'six',
      startedAt: 10_000,
      endsAt: 12_600
    });

    // Simulate 10 non-moment balls advancing clock slightly within 2600ms without resetting timer.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(250);
    }
    expect(ctrl.getState().status).toBe('showing');

    vi.advanceTimersByTime(100);
    expect(ctrl.getState()).toEqual({ status: 'idle' });
    expect(seen[seen.length - 1]).toEqual({ status: 'idle' });
    ctrl.destroy();
  });

  it('restarts timer cleanly when two sixes fire back to back (hides 2600ms after last)', () => {
    const ctrl = new MomentController();
    ctrl.trigger('six');
    vi.advanceTimersByTime(2000);
    expect(ctrl.getState().status).toBe('showing');

    ctrl.trigger('six');
    vi.advanceTimersByTime(2599);
    expect(ctrl.getState().status).toBe('showing');

    vi.advanceTimersByTime(1);
    expect(ctrl.getState()).toEqual({ status: 'idle' });
    ctrl.destroy();
  });

  it('replaces four immediately when wicket fires and expires at 1800ms after wicket', () => {
    const ctrl = new MomentController();
    ctrl.trigger('four');
    vi.advanceTimersByTime(500);
    ctrl.trigger('wicket');

    expect(ctrl.getState().status).toBe('showing');
    if (ctrl.getState().status === 'showing') {
      expect(ctrl.getState()).toMatchObject({ kind: 'wicket' });
    }

    vi.advanceTimersByTime(1799);
    expect(ctrl.getState().status).toBe('showing');
    vi.advanceTimersByTime(1);
    expect(ctrl.getState()).toEqual({ status: 'idle' });
    ctrl.destroy();
  });

  it('ignores triggers while hidden and dismisses/clears cleanly on destroy', () => {
    let hidden = true;
    const ctrl = new MomentController({ isHidden: () => hidden });
    const listener = vi.fn();
    ctrl.subscribe(listener);

    expect(ctrl.trigger('six')).toBe(false);
    expect(ctrl.getState()).toEqual({ status: 'idle' });
    expect(listener).not.toHaveBeenCalled();

    hidden = false;
    expect(ctrl.trigger('four')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    ctrl.destroy();
    vi.advanceTimersByTime(5000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(ctrl.trigger('six')).toBe(false);
  });

  it('never reports showing past endsAt even if timer callback has not run yet', () => {
    let now = 1000;
    const noopTimers = {
      setTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearTimeout: () => {}
    };
    const ctrl = new MomentController({ timers: noopTimers, now: () => now });
    ctrl.trigger('four');
    expect(ctrl.getState().status).toBe('showing');

    now = 2600;
    expect(ctrl.getState()).toEqual({ status: 'idle' });
    ctrl.destroy();
  });
});
