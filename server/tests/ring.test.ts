/**
 * Unit tests for RingBuffer eviction, contiguity detection, and getSince boundary behavior.
 */
import { describe, expect, it } from 'vitest';
import { RingBuffer } from '../src/ws/ring';

function entry(seq: number, gameNo = 1) {
  return { seq, gameNo, json: JSON.stringify({ type: 'ball', seq, gameNo }) };
}

describe('ws/RingBuffer', () => {
  it('pushes contiguous entries and evicts oldest beyond capacity', () => {
    const ring = new RingBuffer(3);
    expect(ring.push(entry(1))).toBe(true);
    expect(ring.push(entry(2))).toBe(true);
    expect(ring.push(entry(3))).toBe(true);
    expect(ring.push(entry(4))).toBe(true);

    expect(ring.size).toBe(3);
    expect(ring.firstSeq).toBe(2);
    expect(ring.lastSeq).toBe(4);
    expect(ring.isContiguous).toBe(true);
  });

  it('detects sequence holes and refuses to serve until reloaded contiguously', () => {
    const ring = new RingBuffer(5);
    expect(ring.push(entry(1))).toBe(true);
    expect(ring.push(entry(3))).toBe(false);

    expect(ring.isContiguous).toBe(false);
    expect(ring.getSince(0)).toBeNull();

    ring.loadContiguous([entry(1), entry(2), entry(3)]);
    expect(ring.isContiguous).toBe(true);
    expect(ring.getSince(1)?.map((e) => e.seq)).toEqual([2, 3]);
  });

  it('enforces getSince boundaries accurately', () => {
    const ring = new RingBuffer(4);
    ring.loadContiguous([entry(5), entry(6), entry(7), entry(8)]);

    expect(ring.getSince(3)).toBeNull(); // needs seq 4 which predates firstSeq=5
    expect(ring.getSince(4)?.map((e) => e.seq)).toEqual([5, 6, 7, 8]);
    expect(ring.getSince(6)?.map((e) => e.seq)).toEqual([7, 8]);
    expect(ring.getSince(8)).toEqual([]);
    expect(ring.getSince(99)).toEqual([]);
    expect(ring.getSince(4, 2)?.map((e) => e.seq)).toEqual([5, 6]);
  });

  it('updates cached commentary in-place so replay entries include commentary', () => {
    const ring = new RingBuffer(4);
    ring.loadContiguous([entry(10), entry(11)]);

    expect(ring.updateCommentary(11, 'FOUR! Shot of the day.', 'llm')).toBe(true);
    expect(ring.updateCommentary(99, 'missing', 'template')).toBe(false);

    const replayed = ring.getSince(9);
    expect(replayed).toHaveLength(2);
    const updated = JSON.parse(replayed![1].json) as {
      commentary?: string;
      commentarySource?: string;
    };
    expect(updated.commentary).toBe('FOUR! Shot of the day.');
    expect(updated.commentarySource).toBe('llm');
  });
});
