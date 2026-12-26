/**
 * Per-match replay history combining the in-memory RingBuffer with PostgreSQL fallback.
 * Preloads live matches on startup and refills automatically if a sequence gap is detected.
 */
import { query } from '../db';
import { toBallDto } from '../domain/dto';
import { BallDto, BallRow, CommentarySource } from '../domain/types';
import { logger } from '../logger';
import { LiveBallMessage } from './protocol';
import { RingBuffer, RingEntry } from './ring';

function rowToRingEntry(row: BallRow): RingEntry {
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

export class MatchHistoryStore {
  private readonly rings = new Map<string, RingBuffer>();
  private readonly refilling = new Set<string>();

  constructor(private readonly ringSize: number) {}

  private getOrCreateRing(matchId: string): RingBuffer {
    let ring = this.rings.get(matchId);
    if (!ring) {
      ring = new RingBuffer(this.ringSize);
      // Start empty rings as non-contiguous until preloaded or fed from seq=1, or refill lazily.
      ring.clear();
      this.rings.set(matchId, ring);
    }
    return ring;
  }

  async preloadLiveMatches(): Promise<void> {
    const res = await query<{ id: string }>("SELECT id FROM matches WHERE status = 'live'");
    for (const row of res.rows) {
      await this.refillRing(row.id);
    }
  }

  async refillRing(matchId: string): Promise<void> {
    if (this.refilling.has(matchId)) return;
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
    } catch (err) {
      logger.warn({ err, matchId }, 'Failed to refill WebSocket ring buffer from DB');
    } finally {
      this.refilling.delete(matchId);
    }
  }

  onLiveBall(dto: BallDto, json: string, liveMsg?: LiveBallMessage): void {
    const ring = this.getOrCreateRing(dto.matchId);
    const entry: RingEntry = {
      seq: dto.seq,
      gameNo: dto.gameNo,
      json,
      dto: liveMsg
    };
    // If ring has never been loaded and receives seq=1, mark contiguous first by calling loadContiguous if empty.
    if (ring.size === 0 && !ring.isContiguous && dto.seq === 1) {
      ring.loadContiguous([entry]);
      return;
    }

    const ok = ring.push(entry);
    if (!ok) {
      logger.warn(
        { matchId: dto.matchId, seq: dto.seq, ringLastSeq: ring.lastSeq },
        'Ring buffer sequence mismatch; clearing and refilling from DB'
      );
      ring.clear();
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
