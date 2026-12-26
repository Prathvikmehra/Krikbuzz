/**
 * Serial per-match ball ingestor and Postgres gap healer for WebSocket hubs in a cluster.
 * Drops duplicates, heals sequence holes from DB with retries, and reconciles missed tail balls.
 */
import { query } from '../db';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { dtoToRingEntry, MatchHistoryStore } from './history';
import { RingEntry } from './ring';

export interface HealerOptions {
  retryDelayMs?: number;
  maxRetries?: number;
  staleMs?: number;
  now?: () => number;
}

export class MatchHealer {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly lastSeqByMatch = new Map<string, number>();
  private readonly lastIngestAt = new Map<string, number>();
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;
  private readonly staleMs: number;
  private readonly now: () => number;

  constructor(
    private readonly history: MatchHistoryStore,
    initialSeqs: Map<string, number> = new Map(),
    options: HealerOptions = {}
  ) {
    for (const [matchId, seq] of initialSeqs.entries()) {
      this.lastSeqByMatch.set(matchId, seq);
    }
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.maxRetries = options.maxRetries ?? 3;
    this.staleMs = options.staleMs ?? 3000;
    this.now = options.now ?? Date.now;
  }

  getLastSeq(matchId: string): number {
    return this.lastSeqByMatch.get(matchId) ?? 0;
  }

  ensureBaseline(matchId: string, latestSeq: number): void {
    if (!this.lastSeqByMatch.has(matchId)) {
      this.lastSeqByMatch.set(matchId, latestSeq);
    }
  }

  // Serializes all ring updates and heals for one match so out-of-order deliveries cannot interleave.
  private enqueue(matchId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(matchId) ?? Promise.resolve();
    const next = prev
      .catch(() => {
        // Keep queue alive if a previous task errored.
      })
      .then(task);
    this.chains.set(matchId, next);
    return next;
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise((r) => setTimeout(r, ms));
  }

  private async loadMissingWithRetries(
    matchId: string,
    afterSeq: number,
    upToSeq?: number
  ): Promise<RingEntry[] | null> {
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        return await this.history.loadMissingRange(matchId, afterSeq, upToSeq);
      } catch (err) {
        logger.warn(
          { err, matchId, afterSeq, upToSeq, attempt: attempt + 1 },
          'Gap heal DB query failed; retrying'
        );
        if (attempt + 1 < this.maxRetries) {
          await this.sleep(this.retryDelayMs);
        }
      }
    }
    return null;
  }

  private pushAndEmit(
    matchId: string,
    entry: RingEntry,
    emitEntry: (entry: RingEntry) => void
  ): void {
    const pushed = this.history.pushEntry(matchId, entry);
    if (!pushed) {
      logger.warn(
        { matchId, seq: entry.seq, ringLast: this.history.getRingLastSeq(matchId) },
        'Ring buffer refused push during ingest; resetting ring contiguity'
      );
      void this.history.clearAndRefill(matchId);
    }
    this.lastSeqByMatch.set(matchId, entry.seq);
    this.lastIngestAt.set(matchId, this.now());
    emitEntry(entry);
  }

  async ingestBall(dto: BallDto, emitEntry: (entry: RingEntry) => void): Promise<void> {
    await this.enqueue(dto.matchId, async () => {
      const matchId = dto.matchId;

      if (!this.lastSeqByMatch.has(matchId)) {
        if (!this.history.isRingContiguous(matchId) && dto.seq > 1) {
          const loaded = await this.history.refillRing(matchId);
          // Initialize lastSeq before dto cleanly when match transitions live lazily.
          const prevLoadedMax = loaded
            .filter((e) => e.seq < dto.seq)
            .reduce((max, e) => Math.max(max, e.seq), 0);
          this.lastSeqByMatch.set(matchId, prevLoadedMax);
        } else {
          this.lastSeqByMatch.set(matchId, this.history.getRingLastSeq(matchId) ?? 0);
        }
      } else if (!this.history.isRingContiguous(matchId) && this.history.getRingSize(matchId) === 0 && dto.seq > 1) {
        await this.history.refillRing(matchId);
      }

      const lastSeq = this.lastSeqByMatch.get(matchId) ?? 0;

      // Duplicate or already-healed delivery: drop silently.
      if (dto.seq <= lastSeq) {
        return;
      }

      // Contiguous next delivery: fast zero-DB path.
      if (dto.seq === lastSeq + 1) {
        const entry = dtoToRingEntry(dto);
        this.pushAndEmit(matchId, entry, emitEntry);
        return;
      }

      // Gap detected (dto.seq > lastSeq + 1): read missing range from DB first.
      const missing = await this.loadMissingWithRetries(matchId, lastSeq, dto.seq - 1);
      if (missing !== null) {
        for (const m of missing) {
          if (m.seq > (this.lastSeqByMatch.get(matchId) ?? 0)) {
            this.pushAndEmit(matchId, m, emitEntry);
          }
        }
        if (dto.seq > (this.lastSeqByMatch.get(matchId) ?? 0)) {
          this.pushAndEmit(matchId, dtoToRingEntry(dto), emitEntry);
        }
        return;
      }

      // DB range retries failed: clear and reload tail cleanly; client lastSent dedupes any overlap.
      const entries = await this.history.clearAndRefill(matchId);
      for (const e of entries) {
        if (e.seq > lastSeq) {
          this.lastSeqByMatch.set(matchId, e.seq);
          this.lastIngestAt.set(matchId, this.now());
          emitEntry(e);
        }
      }
      if (dto.seq > (this.lastSeqByMatch.get(matchId) ?? 0)) {
        this.pushAndEmit(matchId, dtoToRingEntry(dto), emitEntry);
      }
    });
  }

  async reconcileAll(
    force: boolean,
    emitEntry: (entry: RingEntry) => void,
    staleOverrideMs?: number
  ): Promise<void> {
    let rows: Array<{ id: string; last_seq: string }>;
    try {
      const res = await query<{ id: string; last_seq: string }>(
        "SELECT id, last_seq FROM matches WHERE status = 'live'"
      );
      rows = res.rows;
    } catch (err) {
      logger.warn({ err }, 'Cluster reconciler failed to poll live matches');
      return;
    }

    const effectiveStaleMs = staleOverrideMs ?? this.staleMs;
    for (const row of rows) {
      const dbLast = Number(row.last_seq);
      const localLast = this.lastSeqByMatch.get(row.id) ?? 0;
      if (dbLast <= localLast) continue;

      const elapsed = this.now() - (this.lastIngestAt.get(row.id) ?? 0);
      if (!force && elapsed < effectiveStaleMs) {
        continue;
      }

      await this.enqueue(row.id, async () => {
        const currentLast = this.lastSeqByMatch.get(row.id) ?? 0;
        if (dbLast <= currentLast) return;

        const missing = await this.loadMissingWithRetries(row.id, currentLast, dbLast);
        if (missing === null) return;
        for (const m of missing) {
          if (m.seq > (this.lastSeqByMatch.get(row.id) ?? 0)) {
            this.pushAndEmit(row.id, m, emitEntry);
          }
        }
      });
    }
  }
}
