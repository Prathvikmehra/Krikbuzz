/**
 * Per-match replay history combining the in-memory RingBuffer with PostgreSQL fallback.
 * Preloads live matches at startup and supplies DB range reads when the cluster healer fills gaps.
 */
import { query } from '../db';
import { toBallDto } from '../domain/dto';
import { BallDto, BallRow, CommentarySource } from '../domain/types';
import { logger } from '../logger';
import { LiveBallMessage } from './protocol';
import { RingBuffer, RingEntry } from './ring';

export function rowToRingEntry(row: BallRow): RingEntry {
  const dto = toBallDto(row);
  const msg: LiveBallMessage = {
    ...dto,
    emittedAt: new Date(dto.ts).getTime()
  };
  return {
    seq: dto.seq,
    gameNo: dto.gameNo,
    json: JSON.stringify(msg),
    dto: msg
  };
}

export function dtoToRingEntry(dto: BallDto): RingEntry {
  const msg: LiveBallMessage = {
    ...dto,
    emittedAt: Date.now()
  };
  return {
    seq: dto.seq,
    gameNo: dto.gameNo,
    json: JSON.stringify(msg),
    dto: msg
  };
}

export class MatchHistoryStore {
  private readonly rings = new Map<string, RingBuffer>();
  private readonly refilling = new Set<string>();

  constructor(private readonly ringSize: number) {}

  private getOrCreateRing(matchId: string): RingBuffer {
    let ring = this.rings.get(matchId);
    if (!ring) {
      ring = new RingBuffer(this.ringSize);
      // Empty rings start non-contiguous until preloaded or fed from seq=1.
      ring.clear();
      this.rings.set(matchId, ring);
    }
    return ring;
  }

  hasRing(matchId: string): boolean {
    return this.rings.has(matchId);
  }

  getRingSize(matchId: string): number {
    return this.rings.get(matchId)?.size ?? 0;
  }

  isRingContiguous(matchId: string): boolean {
    return this.rings.get(matchId)?.isContiguous ?? false;
  }

  getRingLastSeq(matchId: string): number | null {
    return this.rings.get(matchId)?.lastSeq ?? null;
  }

  async preloadLiveMatches(): Promise<Map<string, number>> {
    const res = await query<{ id: string; last_seq: string }>(
      "SELECT id, last_seq FROM matches WHERE status = 'live'"
    );
    const seqs = new Map<string, number>();
    for (const row of res.rows) {
      await this.refillRing(row.id);
      const ringLast = this.getRingLastSeq(row.id);
      seqs.set(row.id, ringLast ?? Number(row.last_seq));
    }
    return seqs;
  }

  async refillRing(matchId: string): Promise<RingEntry[]> {
    if (this.refilling.has(matchId)) {
      return [];
    }
    this.refilling.add(matchId);
    try {
      const res = await query<BallRow>(
        `SELECT * FROM (
           SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2
         ) sub ORDER BY seq ASC`,
        [matchId, this.ringSize]
      );
      const entries = res.rows.map(rowToRingEntry);
      let ring = this.rings.get(matchId);
      if (!ring) {
        ring = new RingBuffer(this.ringSize);
        this.rings.set(matchId, ring);
      }
      ring.loadContiguous(entries);
      return entries;
    } catch (err) {
      logger.warn({ err, matchId }, 'Failed to refill WebSocket ring buffer from DB');
      return [];
    } finally {
      this.refilling.delete(matchId);
    }
  }

  async clearAndRefill(matchId: string): Promise<RingEntry[]> {
    const ring = this.getOrCreateRing(matchId);
    ring.clear();
    return this.refillRing(matchId);
  }

  async loadMissingRange(
    matchId: string,
    afterSeq: number,
    upToSeq?: number
  ): Promise<RingEntry[]> {
    const res =
      upToSeq !== undefined
        ? await query<BallRow>(
            'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq ASC',
            [matchId, afterSeq, upToSeq]
          )
        : await query<BallRow>(
            'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT 5000',
            [matchId, afterSeq]
          );
    return res.rows.map(rowToRingEntry);
  }

  pushEntry(matchId: string, entry: RingEntry): boolean {
    const ring = this.getOrCreateRing(matchId);
    if (ring.size === 0 && !ring.isContiguous && entry.seq === 1) {
      ring.loadContiguous([entry]);
      return true;
    }
    return ring.push(entry);
  }

  onLiveBall(dto: BallDto, json: string, liveMsg?: LiveBallMessage): void {
    const entry: RingEntry = {
      seq: dto.seq,
      gameNo: dto.gameNo,
      json,
      dto: liveMsg
    };
    const ok = this.pushEntry(dto.matchId, entry);
    if (!ok) {
      logger.warn(
        { matchId: dto.matchId, seq: dto.seq, ringLastSeq: this.getRingLastSeq(dto.matchId) },
        'Ring buffer sequence mismatch; clearing and refilling from DB'
      );
      this.getOrCreateRing(dto.matchId).clear();
      void this.refillRing(dto.matchId);
    }
  }

  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    commentarySource: CommentarySource
  ): boolean {
    const ring = this.rings.get(matchId);
    if (!ring) return false;
    return ring.updateCommentary(seq, commentary, commentarySource);
  }

  async getBallsSince(matchId: string, since: number, max = 5000): Promise<RingEntry[]> {
    const ring = this.rings.get(matchId);
    if (ring) {
      const cached = ring.getSince(since, max);
      if (cached !== null) {
        return cached;
      }
    }

    const res = await query<BallRow>(
      'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3',
      [matchId, since, max]
    );
    return res.rows.map(rowToRingEntry);
  }
}
