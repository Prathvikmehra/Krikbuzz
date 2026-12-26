/**
 * Bounded per-match in-memory ring buffer for pre-serialized ball messages.
 * Serves reconnect storms from RAM when contiguous and refuses to serve any sequence hole.
 */
import { BallDto, CommentarySource } from '../domain/types';

export interface RingEntry {
  seq: number;
  gameNo: number;
  json: string;
  dto?: BallDto & { emittedAt: number };
}

export class RingBuffer {
  private entries: RingEntry[] = [];
  private contiguous = true;

  constructor(private readonly capacity: number) {
    if (capacity < 1) {
      throw new Error('RingBuffer capacity must be at least 1');
    }
  }

  get size(): number {
    return this.entries.length;
  }

  get isContiguous(): boolean {
    return this.contiguous;
  }

  get firstSeq(): number | null {
    return this.entries.length > 0 ? this.entries[0].seq : null;
  }

  get lastSeq(): number | null {
    return this.entries.length > 0 ? this.entries[this.entries.length - 1].seq : null;
  }

  // Appends a live ball; returns false and marks non-contiguous if a sequence hole is detected.
  push(entry: RingEntry): boolean {
    if (!this.contiguous) {
      return false;
    }
    if (this.entries.length > 0) {
      const expected = this.entries[this.entries.length - 1].seq + 1;
      if (entry.seq !== expected) {
        this.contiguous = false;
        return false;
      }
    }

    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.shift();
    }
    return true;
  }

  // Replaces the buffer with the tail of an ascending contiguous history loaded from Postgres.
  loadContiguous(entries: RingEntry[]): void {
    const tail = entries.slice(-this.capacity);
    for (let i = 1; i < tail.length; i++) {
      if (tail[i].seq !== tail[i - 1].seq + 1) {
        this.entries = [];
        this.contiguous = false;
        return;
      }
    }
    this.entries = tail;
    this.contiguous = true;
  }

  clear(): void {
    this.entries = [];
    this.contiguous = false;
  }

  // Updates cached commentary in-place so reconnect replays include the latest commentary line.
  updateCommentary(seq: number, commentary: string, commentarySource: CommentarySource): boolean {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.seq === seq) {
        const parsed =
          entry.dto ?? (JSON.parse(entry.json) as BallDto & { emittedAt: number });
        const updated = {
          ...parsed,
          commentary,
          commentarySource
        };
        entry.dto = updated;
        entry.json = JSON.stringify(updated);
        return true;
      }
      if (entry.seq < seq) {
        break;
      }
    }
    return false;
  }

  // Returns null if the ring cannot guarantee complete coverage starting at since + 1.
  getSince(since: number, max = 5000): RingEntry[] | null {
    if (!this.contiguous || this.entries.length === 0) {
      return null;
    }
    const first = this.entries[0].seq;
    const last = this.entries[this.entries.length - 1].seq;

    if (since >= last) {
      return [];
    }
    if (since + 1 < first) {
      return null;
    }

    const result: RingEntry[] = [];
    for (const entry of this.entries) {
      if (entry.seq > since) {
        result.push(entry);
        if (result.length >= max) {
          break;
        }
      }
    }
    return result;
  }
}
