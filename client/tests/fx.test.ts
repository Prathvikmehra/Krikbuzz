/**
 * Unit tests for Celebrations planner determinism/caps, CanvasEngine rAF stopping, clear on hide, and fx prefs.
 */
import { describe, expect, it } from 'vitest';
import { CelebrationsEngine, RafDriver } from '../src/fx/engine';
import {
  FX_STORAGE_KEY,
  readStoredFxPreference,
  shouldPlayEffects,
  writeStoredFxPreference
} from '../src/fx/fxPreference';
import { MAX_ACTIVE_PARTICLES, MAX_PARTICLE_LIFETIME_MS, planMoment } from '../src/fx/planner';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VIEWPORT = { width: 390, height: 844, heroCenter: { x: 195, y: 200 } };

describe('fx/planner', () => {
  it('produces identical deterministic plans for seeded rng and enforces caps', () => {
    const a = planMoment('six', VIEWPORT, mulberry32(42), { hardwareConcurrency: 8 });
    const b = planMoment('six', VIEWPORT, mulberry32(42), { hardwareConcurrency: 8 });
    expect(a).toEqual(b);

    expect(a.scrimDurationMs).toBe(2400);
    expect(a.particles.length).toBeGreaterThanOrEqual(180);
    expect(a.particles.length).toBeLessThanOrEqual(MAX_ACTIVE_PARTICLES);
    for (const p of a.particles) {
      expect(p.lifeMs).toBeLessThanOrEqual(MAX_PARTICLE_LIFETIME_MS);
    }

    const fourPlan = planMoment('four', VIEWPORT, mulberry32(7), { hardwareConcurrency: 8 });
    expect(fourPlan.scrimDurationMs).toBe(0);
    expect(fourPlan.particles.length).toBe(54); // 36 sparks + 18 ribbons

    const wicketPlan = planMoment('wicket', VIEWPORT, mulberry32(9), { hardwareConcurrency: 8 });
    expect(wicketPlan.scrimDurationMs).toBe(0);
    expect(wicketPlan.rings).toHaveLength(1);
    expect(wicketPlan.particles.length).toBe(40);
  });

  it('halves particle counts when navigator.hardwareConcurrency <= 4', () => {
    const full = planMoment('four', VIEWPORT, mulberry32(11), { hardwareConcurrency: 8 });
    const half = planMoment('four', VIEWPORT, mulberry32(11), { hardwareConcurrency: 4 });
    expect(half.particles.length).toBe(Math.round(full.particles.length / 2));

    const wicketHalf = planMoment('wicket', VIEWPORT, mulberry32(11), { hardwareConcurrency: 2 });
    expect(wicketHalf.particles.length).toBe(20);
  });
});

describe('fx/engine', () => {
  it('runs rAF loop only while particles/effects are alive and stops cleanly when empty or cleared', () => {
    let clock = 0;
    let nextId = 1;
    const queued = new Map<number, (ts: number) => void>();
    const driver: RafDriver = {
      requestAnimationFrame: (cb) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id) => {
        queued.delete(id);
      },
      now: () => clock
    };

    const engine = new CelebrationsEngine(driver);
    expect(engine.isRunning()).toBe(false);

    const plan = planMoment('four', VIEWPORT, mulberry32(3), { hardwareConcurrency: 8 });
    engine.play(plan);
    expect(engine.isRunning()).toBe(true);

    // Step simulated frames until all particles expire (~1.5s).
    for (let step = 0; step < 60 && engine.isRunning(); step++) {
      clock += 40;
      const entries = Array.from(queued.entries());
      queued.clear();
      for (const [, cb] of entries) {
        cb(clock);
      }
    }
    expect(engine.isRunning()).toBe(false);
    expect(engine.activeCount()).toBe(0);

    // clear() immediately stops loop on visibility hidden.
    engine.play(planMoment('six', VIEWPORT, mulberry32(5), { hardwareConcurrency: 8 }));
    expect(engine.isRunning()).toBe(true);
    engine.clear();
    expect(engine.isRunning()).toBe(false);
    expect(engine.activeCount()).toBe(0);
    engine.destroy();
  });
});

describe('fx/fxPreference', () => {
  it('persists toggle cleanly and disables effects for reduced-motion or saveData', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      }
    };

    expect(readStoredFxPreference(storage)).toBe(true);
    writeStoredFxPreference(storage, false);
    expect(map.get(FX_STORAGE_KEY)).toBe('false');
    expect(readStoredFxPreference(storage)).toBe(false);

    expect(shouldPlayEffects({ fxEnabled: true, reducedMotion: false, saveData: false })).toBe(true);
    expect(shouldPlayEffects({ fxEnabled: false, reducedMotion: false, saveData: false })).toBe(false);
    expect(shouldPlayEffects({ fxEnabled: true, reducedMotion: true, saveData: false })).toBe(false);
    expect(shouldPlayEffects({ fxEnabled: true, reducedMotion: false, saveData: true })).toBe(false);
  });
});
