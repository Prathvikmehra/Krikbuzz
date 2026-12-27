/**
 * Zero-dependency Canvas 2D celebration particle & shockwave engine using typed-array pooling.
 * Runs requestAnimationFrame strictly while effects are active, reads CSS tokens live, and stops on hide.
 */
import {
  FxColorRole,
  FxParticleShape,
  MAX_ACTIVE_PARTICLES,
  MAX_PARTICLE_LIFETIME_MS,
  MomentPlan,
  PlannedParticle,
  PlannedRing
} from './planner';

export interface RafDriver {
  requestAnimationFrame: (cb: (ts: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  now: () => number;
}

const DEFAULT_RAF: RafDriver = {
  requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
  cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
};

const ROLE_ORDER: readonly FxColorRole[] = ['marigold', 'ivory', 'red', 'teal'];
const SHAPE_INDEX: Record<FxParticleShape, number> = {
  spark: 0,
  ribbon: 1,
  shard: 2,
  rocket: 3
};

function readPaletteFromCss(): Record<FxColorRole, string> {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
    return {
      marigold: '#FFC93C',
      ivory: '#FFFDF9',
      red: '#B3122B',
      teal: '#0F6B5C'
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string): string => {
    const val = styles.getPropertyValue(name).trim();
    return val || fallback;
  };
  return {
    marigold: pick('--gold', '#FFC93C'),
    ivory: pick('--slab-text', '#FFFDF9'),
    red: pick('--live', '#B3122B'),
    teal: pick('--four', '#0F6B5C')
  };
}

export class CelebrationsEngine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private width = 360;
  private height = 740;
  private lastTickMs = 0;
  private destroyed = false;

  // Typed-array fixed particle pool (max 220 active entries).
  private readonly px = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly py = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly pvx = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly pvy = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly page = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly plife = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly psize = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly pgravity = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly pdrag = new Float32Array(MAX_ACTIVE_PARTICLES);
  private readonly pactive = new Uint8Array(MAX_ACTIVE_PARTICLES);
  private readonly pcolor = new Uint8Array(MAX_ACTIVE_PARTICLES);
  private readonly pshape = new Uint8Array(MAX_ACTIVE_PARTICLES);
  private readonly ptwinkle = new Uint8Array(MAX_ACTIVE_PARTICLES);

  private pendingParticles: Array<{ spawnAtMs: number; spec: PlannedParticle }> = [];
  private pendingRings: Array<{ spawnAtMs: number; spec: PlannedRing }> = [];
  private activeRings: Array<{ ageMs: number; spec: PlannedRing }> = [];
  private scrimStartMs = 0;
  private scrimEndMs = 0;
  private palette: Record<FxColorRole, string> = readPaletteFromCss();

  constructor(private readonly raf: RafDriver = DEFAULT_RAF) {}

  attach(container: HTMLElement): void {
    if (this.destroyed || this.canvas) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'fx-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize(window.innerWidth, window.innerHeight);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resize(window.innerWidth, window.innerHeight);
      });
      this.resizeObserver.observe(document.documentElement);
    }
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    if (!this.canvas) return;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  play(plan: MomentPlan): void {
    if (this.destroyed) return;
    this.palette = readPaletteFromCss();
    const now = this.raf.now();

    for (const p of plan.particles) {
      this.pendingParticles.push({ spawnAtMs: now + p.delayMs, spec: p });
    }
    for (const r of plan.rings) {
      this.pendingRings.push({ spawnAtMs: now + r.delayMs, spec: r });
    }
    if (plan.scrimDurationMs > 0) {
      this.scrimStartMs = now;
      this.scrimEndMs = now + plan.scrimDurationMs;
    }

    if (this.rafId === null) {
      this.lastTickMs = now;
      this.rafId = this.raf.requestAnimationFrame(this.tick);
    }
  }

  isRunning(): boolean {
    return this.rafId !== null;
  }

  activeCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_ACTIVE_PARTICLES; i++) {
      if (this.pactive[i] === 1) count++;
    }
    return count;
  }

  clear(): void {
    this.pactive.fill(0);
    this.pendingParticles = [];
    this.pendingRings = [];
    this.activeRings = [];
    this.scrimStartMs = 0;
    this.scrimEndMs = 0;
    if (this.rafId !== null) {
      this.raf.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.width, this.height);
    }
  }

  destroy(): void {
    this.clear();
    this.destroyed = true;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
    }
    this.ctx = null;
  }

  private spawnIntoPool(spec: PlannedParticle): void {
    for (let i = 0; i < MAX_ACTIVE_PARTICLES; i++) {
      if (this.pactive[i] === 0) {
        this.pactive[i] = 1;
        this.px[i] = spec.x;
        this.py[i] = spec.y;
        this.pvx[i] = spec.vx;
        this.pvy[i] = spec.vy;
        this.page[i] = 0;
        this.plife[i] = Math.min(MAX_PARTICLE_LIFETIME_MS, spec.lifeMs);
        this.psize[i] = spec.size;
        this.pgravity[i] = spec.gravity;
        this.pdrag[i] = spec.drag;
        this.pcolor[i] = Math.max(0, ROLE_ORDER.indexOf(spec.color));
        this.pshape[i] = SHAPE_INDEX[spec.shape];
        this.ptwinkle[i] = spec.twinkle ? 1 : 0;
        return;
      }
    }
  }

  private readonly tick = (ts: number): void => {
    if (this.destroyed) {
      this.rafId = null;
      return;
    }

    const dtMs = Math.min(50, Math.max(1, ts - this.lastTickMs));
    const dtSec = dtMs / 1000;
    this.lastTickMs = ts;

    // Drain due staggered particles & rings.
    if (this.pendingParticles.length > 0) {
      const remaining: typeof this.pendingParticles = [];
      for (const item of this.pendingParticles) {
        if (ts >= item.spawnAtMs) {
          this.spawnIntoPool(item.spec);
        } else {
          remaining.push(item);
        }
      }
      this.pendingParticles = remaining;
    }
    if (this.pendingRings.length > 0) {
      const remainingRings: typeof this.pendingRings = [];
      for (const item of this.pendingRings) {
        if (ts >= item.spawnAtMs) {
          this.activeRings.push({ ageMs: 0, spec: item.spec });
        } else {
          remainingRings.push(item);
        }
      }
      this.pendingRings = remainingRings;
    }

    const ctx = this.ctx;
    if (ctx) {
      ctx.clearRect(0, 0, this.width, this.height);
    }

    // Draw dark scrim for SIX fireworks so they pop cleanly over light theme too.
    const hasScrim = this.scrimEndMs > ts;
    if (hasScrim && ctx) {
      const total = Math.max(1, this.scrimEndMs - this.scrimStartMs);
      const progress = Math.min(1, Math.max(0, (ts - this.scrimStartMs) / total));
      const alpha = progress < 0.12 ? (progress / 0.12) * 0.44 : (1 - (progress - 0.12) / 0.88) * 0.44;
      if (alpha > 0.01) {
        ctx.fillStyle = `rgba(10, 14, 12, ${alpha.toFixed(3)})`;
        ctx.fillRect(0, 0, this.width, this.height);
      }
    }

    // Update & render active rings.
    if (this.activeRings.length > 0) {
      const nextRings: typeof this.activeRings = [];
      for (const ring of this.activeRings) {
        ring.ageMs += dtMs;
        const p = ring.ageMs / ring.spec.durationMs;
        if (p < 1) {
          nextRings.push(ring);
          if (ctx) {
            ctx.save();
            ctx.globalAlpha = Math.max(0, 1 - p) * 0.85;
            ctx.strokeStyle = this.palette[ring.spec.color];
            ctx.lineWidth = 3.5 * (1 - p * 0.5);
            ctx.beginPath();
            ctx.arc(ring.spec.x, ring.spec.y, 12 + ring.spec.maxRadius * p, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
      this.activeRings = nextRings;
    }

    // Integrate physics & draw active particles.
    let aliveParticles = 0;
    const dragPow = dtSec * 60;
    for (let i = 0; i < MAX_ACTIVE_PARTICLES; i++) {
      if (this.pactive[i] === 0) continue;
      const age = this.page[i] + dtMs;
      const life = this.plife[i];
      if (age >= life) {
        this.pactive[i] = 0;
        continue;
      }

      this.page[i] = age;
      const dragFactor = Math.pow(this.pdrag[i], dragPow);
      const vx = this.pvx[i] * dragFactor;
      const vy = (this.pvy[i] + this.pgravity[i] * dtSec) * dragFactor;
      const x = this.px[i] + vx * dtSec;
      const y = this.py[i] + vy * dtSec;
      this.pvx[i] = vx;
      this.pvy[i] = vy;
      this.px[i] = x;
      this.py[i] = y;
      aliveParticles++;

      if (ctx) {
        const lifeFrac = age / life;
        let alpha = Math.max(0, 1 - lifeFrac);
        if (this.ptwinkle[i] === 1 && Math.floor(age / 90) % 2 === 0) {
          alpha *= 0.65;
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = this.palette[ROLE_ORDER[this.pcolor[i]] ?? 'ivory'];
        const size = this.psize[i];
        const shape = this.pshape[i];
        if (shape === 1) {
          ctx.fillRect(x - size, y - size * 0.4, size * 2, size * 0.8);
        } else if (shape === 2) {
          ctx.fillRect(x - size * 0.6, y - size * 0.6, size * 1.2, size * 1.2);
        } else {
          ctx.beginPath();
          ctx.arc(x, y, size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    const stillNeedsFrames =
      aliveParticles > 0 ||
      this.pendingParticles.length > 0 ||
      this.pendingRings.length > 0 ||
      this.activeRings.length > 0 ||
      hasScrim;

    if (stillNeedsFrames) {
      this.rafId = this.raf.requestAnimationFrame(this.tick);
    } else {
      this.rafId = null;
      if (ctx) ctx.clearRect(0, 0, this.width, this.height);
    }
  };
}
