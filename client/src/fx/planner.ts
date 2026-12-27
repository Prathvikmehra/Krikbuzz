/**
 * Pure deterministic celebration planner for SIX, FOUR, and WICKET canvas effects.
 * Caps particle lifetime at <= 3000ms, active pool at <= 220, and halves counts on low-core devices.
 */
import type { MomentKind } from '../feed/moment';

export const MAX_ACTIVE_PARTICLES = 220;
export const MAX_PARTICLE_LIFETIME_MS = 3000;

export type FxColorRole = 'marigold' | 'ivory' | 'red' | 'teal';
export type FxParticleShape = 'spark' | 'ribbon' | 'shard' | 'rocket';

export interface ViewportMetrics {
  width: number;
  height: number;
  heroCenter: { x: number; y: number };
}

export interface PerfHints {
  hardwareConcurrency?: number;
}

export interface PlannedParticle {
  delayMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  lifeMs: number;
  size: number;
  gravity: number;
  drag: number;
  color: FxColorRole;
  shape: FxParticleShape;
  twinkle: boolean;
}

export interface PlannedRing {
  delayMs: number;
  x: number;
  y: number;
  maxRadius: number;
  durationMs: number;
  color: FxColorRole;
}

export interface MomentPlan {
  kind: MomentKind;
  totalDurationMs: number;
  scrimDurationMs: number;
  rings: PlannedRing[];
  particles: PlannedParticle[];
}

const SIX_COLORS: readonly FxColorRole[] = ['marigold', 'ivory', 'red', 'teal'];
const FOUR_COLORS: readonly FxColorRole[] = ['teal', 'ivory'];
const WICKET_COLORS: readonly FxColorRole[] = ['red', 'ivory'];

function clampLife(ms: number): number {
  return Math.max(150, Math.min(MAX_PARTICLE_LIFETIME_MS, Math.round(ms)));
}

export function planMoment(
  kind: MomentKind,
  viewport: ViewportMetrics,
  rng: () => number = Math.random,
  perf: PerfHints = {}
): MomentPlan {
  const lowPerf = (perf.hardwareConcurrency ?? 8) <= 4;
  const scale = lowPerf ? 0.5 : 1;
  const w = Math.max(320, viewport.width);
  const h = Math.max(400, viewport.height);
  const particles: PlannedParticle[] = [];
  const rings: PlannedRing[] = [];

  if (kind === 'six') {
    // 3 staggered firework shells (60-64 particles each) + 20 streamers keeps peak active <= 220.
    const shellCount = 3;
    const baseDelayStep = 320;

    for (let s = 0; s < shellCount; s++) {
      const launchAt = s * baseDelayStep;
      const riseMs = 340 + Math.round(rng() * 120);
      const targetX = w * (0.18 + (s + rng() * 0.45) * (0.64 / shellCount));
      const targetY = h * (0.18 + rng() * 0.34); // Upper 60% of the screen.
      const startX = targetX + (rng() - 0.5) * 40;
      const startY = h - 12;

      particles.push({
        delayMs: launchAt,
        x: startX,
        y: startY,
        vx: (targetX - startX) / (riseMs / 1000),
        vy: (targetY - startY) / (riseMs / 1000),
        lifeMs: clampLife(riseMs),
        size: 3.5,
        gravity: 40,
        drag: 0.99,
        color: 'ivory',
        shape: 'rocket',
        twinkle: false
      });

      const burstAt = launchAt + riseMs;
      const burstCount = Math.round((60 + Math.floor(rng() * 8)) * scale);
      for (let i = 0; i < burstCount; i++) {
        const angle = (Math.PI * 2 * i) / burstCount + (rng() - 0.5) * 0.12;
        const speed = 130 + rng() * 200;
        particles.push({
          delayMs: burstAt,
          x: targetX,
          y: targetY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          lifeMs: clampLife(900 + rng() * 480),
          size: 2.6 + rng() * 1.8,
          gravity: 220,
          drag: 0.97,
          color: SIX_COLORS[(s + i) % SIX_COLORS.length],
          shape: 'spark',
          twinkle: i % 2 === 0
        });
      }
    }

    const streamerCount = Math.round(20 * scale);
    for (let i = 0; i < streamerCount; i++) {
      particles.push({
        delayMs: 260 + Math.round(rng() * 520),
        x: w * (0.1 + rng() * 0.8),
        y: h * (0.12 + rng() * 0.25),
        vx: (rng() - 0.5) * 70,
        vy: 50 + rng() * 90,
        lifeMs: clampLife(1200 + rng() * 500),
        size: 5,
        gravity: 120,
        drag: 0.985,
        color: SIX_COLORS[i % SIX_COLORS.length],
        shape: 'ribbon',
        twinkle: false
      });
    }

    return {
      kind,
      totalDurationMs: 2600,
      scrimDurationMs: 2400,
      rings,
      particles: particles.slice(0, MAX_ACTIVE_PARTICLES)
    };
  }

  if (kind === 'four') {
    const { x: ox, y: oy } = viewport.heroCenter;
    const sparkCount = Math.round(36 * scale);
    for (let i = 0; i < sparkCount; i++) {
      const angle = (Math.PI * 2 * i) / sparkCount + (rng() - 0.5) * 0.14;
      const speed = 110 + rng() * 165;
      particles.push({
        delayMs: 0,
        x: ox,
        y: oy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 40,
        lifeMs: clampLife(850 + rng() * 400),
        size: 2.5 + rng() * 1.5,
        gravity: 240,
        drag: 0.97,
        color: FOUR_COLORS[i % FOUR_COLORS.length],
        shape: 'spark',
        twinkle: i % 3 === 0
      });
    }

    const ribbonCount = Math.round(18 * scale);
    for (let i = 0; i < ribbonCount; i++) {
      const angle = -Math.PI + (Math.PI * (i + 0.5)) / ribbonCount;
      const speed = 90 + rng() * 130;
      particles.push({
        delayMs: 40,
        x: ox,
        y: oy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 30,
        lifeMs: clampLife(950 + rng() * 350),
        size: 4.5,
        gravity: 170,
        drag: 0.98,
        color: FOUR_COLORS[i % FOUR_COLORS.length],
        shape: 'ribbon',
        twinkle: false
      });
    }

    return {
      kind,
      totalDurationMs: 1400,
      scrimDurationMs: 0,
      rings,
      particles: particles.slice(0, MAX_ACTIVE_PARTICLES)
    };
  }

  // Wicket: expanding red shockwave ring + falling red & ivory shards (zero shake, zero rapid flash).
  const { x: ox, y: oy } = viewport.heroCenter;
  rings.push({
    delayMs: 0,
    x: ox,
    y: oy,
    maxRadius: Math.min(w, h) * 0.48,
    durationMs: 750,
    color: 'red'
  });

  const shardCount = Math.round(40 * scale);
  for (let i = 0; i < shardCount; i++) {
    const angle = (Math.PI * 2 * i) / shardCount + (rng() - 0.5) * 0.2;
    const speed = 75 + rng() * 140;
    particles.push({
      delayMs: Math.round(rng() * 120),
      x: ox + (rng() - 0.5) * 32,
      y: oy + (rng() - 0.5) * 16,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 60,
      lifeMs: clampLife(950 + rng() * 500),
      size: 4 + rng() * 2.5,
      gravity: 280,
      drag: 0.975,
      color: WICKET_COLORS[i % WICKET_COLORS.length],
      shape: 'shard',
      twinkle: false
    });
  }

  return {
    kind,
    totalDurationMs: 1600,
    scrimDurationMs: 0,
    rings,
    particles: particles.slice(0, MAX_ACTIVE_PARTICLES)
  };
}
