/**
 * Integration tests for the WebSocket hub against real PostgreSQL and an ephemeral HTTP server.
 * Verifies replay, concurrent join/advance race safety, fan-out, gap/reset, upgrade errors, and slow clients.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { getCluster } from '../src/cluster/cluster';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { BallDto, BallInput } from '../src/domain/types';
import { advanceMatch, insertBallForMatch } from '../src/sim/advance';
import { startHub, WsHubController } from '../src/ws/hub';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;
let server: http.Server;
let hub: WsHubController;
let wsBaseUrl: string;

interface ParsedMsg {
  type: string;
  seq?: number;
  [key: string]: unknown;
}

function connectWs(
  pathAndQuery: string
): Promise<{ ws: WebSocket; messages: ParsedMsg[]; waitFor: (pred: (msgs: ParsedMsg[]) => boolean, timeoutMs?: number) => Promise<ParsedMsg[]> }> {
  return new Promise((resolve, reject) => {
    const messages: ParsedMsg[] = [];
    const waiters: Array<{ pred: (msgs: ParsedMsg[]) => boolean; resolve: (m: ParsedMsg[]) => void; timer: NodeJS.Timeout }> = [];

    const checkWaiters = (): void => {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(messages)) {
          clearTimeout(waiters[i].timer);
          const done = waiters.splice(i, 1)[0];
          done.resolve([...messages]);
        }
      }
    };

    const ws = new WebSocket(`${wsBaseUrl}${pathAndQuery}`);
    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as ParsedMsg;
      messages.push(parsed);
      checkWaiters();
    });
    ws.once('open', () => {
      resolve({
        ws,
        messages,
        waitFor: (pred, timeoutMs = 10000) => {
          if (pred(messages)) return Promise.resolve([...messages]);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              rej(new Error(`Timed out waiting for WS condition; got ${messages.length} messages`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        }
      });
    });
    ws.once('error', (err) => reject(err));
  });
}

function expectUpgradeStatus(pathAndQuery: string, expectedStatus: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${pathAndQuery}`);
    let settled = false;
    ws.once('unexpected-response', (_req, res) => {
      settled = true;
      try {
        expect(res.statusCode).toBe(expectedStatus);
        ws.terminate();
        resolve();
      } catch (err) {
        reject(err);
      }
    });
    ws.once('open', () => {
      if (!settled) {
        ws.terminate();
        reject(new Error(`Expected HTTP ${expectedStatus} upgrade failure, but socket opened`));
      }
    });
    ws.once('error', () => {
      // Ignored after unexpected-response.
    });
  });
}

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
  const app = createApp(cfg);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  hub = await startHub(server, cfg, { maxBufferedBytes: 8192 });
});

afterAll(async () => {
  await teardownTestDb();
});

async function cleanupServer(): Promise<void> {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('ws/hub integration', () => {
  it('sends hello first, replays since=n, emits caught_up, streams live balls, and answers ping', async () => {
    try {
      for (let i = 0; i < 4; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES);
      }

      const client = await connectWs('/ws?matchId=demo&since=1');
      await client.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up'));

      await advanceMatch('demo', cfg.RETAIN_GAMES);
      await client.waitFor((msgs) => msgs.some((m) => m.type === 'ball' && m.seq === 5));

      client.ws.send(JSON.stringify({ type: 'ping' }));
      client.ws.send('not-valid-json');
      await client.waitFor((msgs) => msgs.some((m) => m.type === 'pong'));

      expect(client.messages[0].type).toBe('hello');
      const replayedAndLiveSeqs = client.messages
        .filter((m) => m.type === 'ball')
        .map((m) => m.seq);
      expect(replayedAndLiveSeqs).toEqual([2, 3, 4, 5]);

      for (const m of client.messages) {
        if (m.type !== 'ball') {
          expect('seq' in m).toBe(false);
        }
      }

      client.ws.close();
    } finally {
      await cleanupServer();
    }
  });

  it('delivers strictly contiguous seqs with zero gaps/dupes when connecting concurrently with advanceMatch', async () => {
    try {
      for (let i = 0; i < 5; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES);
      }

      const advancers = (async () => {
        for (let i = 0; i < 10; i++) {
          await advanceMatch('demo', cfg.RETAIN_GAMES);
        }
      })();

      const client = await connectWs('/ws?matchId=demo&since=2');
      await advancers;
      await client.waitFor((msgs) => msgs.some((m) => m.type === 'ball' && m.seq === 15), 20000);

      const seqs = client.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      expect(seqs).toEqual(Array.from({ length: 13 }, (_, i) => i + 3));
      client.ws.close();
    } finally {
      await cleanupServer();
    }
  });

  it('fans out 8 live ticks to 20 concurrent clients without missing a ball', async () => {
    try {
      const clients = await Promise.all(
        Array.from({ length: 20 }, () => connectWs('/ws?matchId=demo&since=0'))
      );
      await Promise.all(
        clients.map((c) => c.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up')))
      );

      for (let i = 0; i < 8; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES);
      }

      await Promise.all(
        clients.map((c) => c.waitFor((msgs) => msgs.some((m) => m.type === 'ball' && m.seq === 8)))
      );

      for (const c of clients) {
        const seqs = c.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
        expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        c.ws.close();
      }
    } finally {
      await cleanupServer();
    }
  });

  it('sends reset when since > latestSeq and gap when history before oldestSeq was pruned', async () => {
    try {
      for (let i = 0; i < 5; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES);
      }

      const resetClient = await connectWs('/ws?matchId=demo&since=99');
      await resetClient.waitFor((msgs) => msgs.some((m) => m.type === 'reset'));
      expect(resetClient.messages.find((m) => m.type === 'reset')).toEqual({
        type: 'reset',
        latestSeq: 5
      });
      resetClient.ws.close();

      // Simulate old-game pruning removing seq 1..2 directly in DB, and clear ring via restart.
      await query("DELETE FROM balls WHERE match_id = 'demo' AND seq <= 2");
      await cleanupServer();
      const app = createApp(cfg);
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as AddressInfo;
      wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
      hub = await startHub(server, cfg, { maxBufferedBytes: 8192 });

      const gapClient = await connectWs('/ws?matchId=demo&since=0');
      await gapClient.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up'));

      expect(gapClient.messages.find((m) => m.type === 'gap')).toEqual({
        type: 'gap',
        fromSeq: 1,
        toSeq: 2
      });
      const seqs = gapClient.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      expect(seqs).toEqual([3, 4, 5]);
      gapClient.ws.close();
    } finally {
      await cleanupServer();
    }
  });

  it('rejects unknown match with 404 and invalid since with 400 at upgrade', async () => {
    try {
      await expectUpgradeStatus('/ws?matchId=missing-match&since=0', 404);
      await expectUpgradeStatus('/ws?matchId=demo&since=abc', 400);
    } finally {
      await cleanupServer();
    }
  });

  it('terminates a slow consumer without blocking healthy clients', async () => {
    try {
      const slow = await connectWs('/ws?matchId=demo&since=0');
      const healthy = await connectWs('/ws?matchId=demo&since=0');
      await Promise.all([
        slow.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up')),
        healthy.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up'))
      ]);

      // Pause the slow client so TCP backpressure builds server bufferedAmount > 8 KB.
      slow.ws.pause();

      const fakeDto: BallDto = {
        type: 'ball',
        seq: 1,
        matchId: 'demo',
        gameNo: 1,
        innings: 1,
        over: 1,
        delivery: 1,
        legal: true,
        batter: 'Aarav Patel',
        nonStriker: 'Devansh Shah',
        bowler: 'Meet Pandya',
        runsBat: 4,
        extraType: null,
        extraRuns: 0,
        totalRuns: 4,
        wicket: false,
        wicketKind: null,
        playerOut: null,
        commentary: 'x'.repeat(4000),
        commentarySource: null,
        ts: new Date().toISOString(),
        score: { runs: 4, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 24 }
      };

      // Emit batches with brief yields so healthy drains while the paused socket overflows bufferedAmount.
      let lastSeqSent = 0;
      for (let batch = 0; batch < 100 && hub.connectionCount() === 2; batch++) {
        for (let k = 0; k < 25; k++) {
          lastSeqSent += 1;
          getCluster().publishBall({ ...fakeDto, seq: lastSeqSent });
        }
        await new Promise((r) => setTimeout(r, 5));
      }

      // Resume client socket so it observes the server-initiated termination, then verify healthy still gets balls.
      slow.ws.resume();
      const finalSeq = lastSeqSent + 1;
      getCluster().publishBall({ ...fakeDto, seq: finalSeq });

      await healthy.waitFor((msgs) => msgs.some((m) => m.type === 'ball' && m.seq === finalSeq));
      await new Promise((r) => setTimeout(r, 50));

      expect(hub.connectionCount()).toBe(1);
      expect(slow.ws.readyState).not.toBe(WebSocket.OPEN);
      expect(healthy.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual(
        Array.from({ length: finalSeq }, (_, i) => i + 1)
      );
      healthy.ws.close();
    } finally {
      await cleanupServer();
    }
  });

  it('broadcasts over_scored and leaderboard messages without any seq field when an over finishes', async () => {
    try {
      const client = await connectWs('/ws?matchId=demo&since=0');
      await client.waitFor((msgs) => msgs.some((m) => m.type === 'caught_up'));

      const baseBall: BallInput = {
        innings: 1,
        over: 1,
        delivery: 1,
        batter: 'Aarav Patel',
        nonStriker: 'Devansh Shah',
        bowler: 'Meet Pandya',
        runsBat: 2,
        extraType: null,
        extraRuns: 0,
        wicket: false,
        wicketKind: null,
        playerOut: null
      };

      for (let d = 1; d <= 6; d++) {
        await insertBallForMatch('demo', { ...baseBall, delivery: d });
      }

      await client.waitFor(
        (msgs) =>
          msgs.some((m) => m.type === 'over_scored') &&
          msgs.some((m) => m.type === 'leaderboard')
      );

      const overScored = client.messages.find((m) => m.type === 'over_scored')!;
      const leaderboard = client.messages.find((m) => m.type === 'leaderboard')!;

      expect(overScored).toMatchObject({
        type: 'over_scored',
        matchId: 'demo',
        gameNo: 1,
        innings: 1,
        over: 1,
        runs: 12,
        bucket: '11+'
      });
      expect('seq' in overScored).toBe(false);
      expect(leaderboard).toMatchObject({
        type: 'leaderboard',
        matchId: 'demo'
      });
      expect('seq' in leaderboard).toBe(false);

      client.ws.close();
    } finally {
      await cleanupServer();
    }
  });
});
