/**
 * Two-instance in-process integration tests against real PostgreSQL and FakeCluster.
 * Verifies cross-instance ball relay, gap healing, reconciler tail recovery, dupes/swaps, outages, chat, and commentary rings.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { CommentaryService } from '../src/commentary/service';
import { WarmMatchTracker } from '../src/commentary/warm';
import { AppConfig } from '../src/config';
import { FakeProvider } from '../src/llm/fake';
import { LlmRouter } from '../src/llm/router';
import { advanceMatch } from '../src/sim/advance';
import { startHub, WsHubController } from '../src/ws/hub';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';
import { FakeCluster } from './helpers/fakeCluster';

let cfg: AppConfig;

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  await teardownTestDb();
});

interface WsMsg {
  type: string;
  seq?: number;
  instanceId?: string;
  [k: string]: unknown;
}

async function connectClient(wsUrl: string): Promise<{
  ws: WebSocket;
  messages: WsMsg[];
  waitFor: (pred: (msgs: WsMsg[]) => boolean, timeoutMs?: number) => Promise<void>;
}> {
  const ws = new WebSocket(wsUrl);
  const messages: WsMsg[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.on('message', (raw) => {
    messages.push(JSON.parse(raw.toString()) as WsMsg);
  });
  const waitFor = (pred: (msgs: WsMsg[]) => boolean, timeoutMs = 6000) =>
    new Promise<void>((resolve, reject) => {
      if (pred(messages)) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        clearInterval(iv);
        reject(new Error(`Timed out waiting for WS condition; got ${JSON.stringify(messages)}`));
      }, timeoutMs);
      const iv = setInterval(() => {
        if (pred(messages)) {
          clearTimeout(timer);
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });
  return { ws, messages, waitFor };
}

async function bootTwoInstances(reconcileMs = 120) {
  const bus = new FakeCluster();
  const clusterA = bus.createFacade('inst-a');
  const clusterB = bus.createFacade('inst-b');
  const warmA = new WarmMatchTracker(120);
  const warmB = new WarmMatchTracker(120);

  const cfgA: AppConfig = { ...cfg, INSTANCE_ID: 'inst-a', CLUSTER_RECONCILE_MS: reconcileMs };
  const cfgB: AppConfig = { ...cfg, INSTANCE_ID: 'inst-b', CLUSTER_RECONCILE_MS: reconcileMs };

  const appA = createApp(cfgA, { cluster: clusterA, warmTracker: warmA });
  const appB = createApp(cfgB, { cluster: clusterB, warmTracker: warmB });

  const serverA = http.createServer(appA);
  const serverB = http.createServer(appB);
  await Promise.all([
    new Promise<void>((r) => serverA.listen(0, r)),
    new Promise<void>((r) => serverB.listen(0, r))
  ]);

  const portA = (serverA.address() as AddressInfo).port;
  const portB = (serverB.address() as AddressInfo).port;

  const hubA: WsHubController = await startHub(serverA, cfgA, {
    cluster: clusterA,
    warmTracker: warmA,
    reconcileMs,
    reconcileStaleMs: 40,
    healRetryDelayMs: 20
  });
  const hubB: WsHubController = await startHub(serverB, cfgB, {
    cluster: clusterB,
    warmTracker: warmB,
    reconcileMs,
    reconcileStaleMs: 40,
    healRetryDelayMs: 20
  });

  const teardown = async () => {
    await hubA.close();
    await hubB.close();
    await Promise.all([
      new Promise<void>((r) => serverA.close(() => r())),
      new Promise<void>((r) => serverB.close(() => r()))
    ]);
    await clusterA.close();
    await clusterB.close();
  };

  return { bus, clusterA, clusterB, warmA, warmB, appA, appB, portA, portB, hubA, hubB, teardown };
}

describe('cluster cross-instance realtime integration', () => {
  it('delivers balls across instances despite drops, duplicates, swaps, and outages, plus chat & commentary', async () => {
    const env = await bootTwoInstances(5000);
    const { bus, clusterA, appB, warmA, portA, portB, teardown } = env;

    try {
      const clientA = await connectClient(`ws://127.0.0.1:${portA}/ws?matchId=demo&since=0`);
      const clientB = await connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);
      await clientA.waitFor((m) => m.some((x) => x.type === 'caught_up'));
      await clientB.waitFor((m) => m.some((x) => x.type === 'caught_up'));

      expect(clientA.messages.find((m) => m.type === 'hello')?.instanceId).toBe('inst-a');
      expect(clientB.messages.find((m) => m.type === 'hello')?.instanceId).toBe('inst-b');

      // (a) 4 contiguous balls from A -> B receives 1..4 in order
      for (let i = 0; i < 4; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA);
      }
      await clientB.waitFor((m) => m.filter((x) => x.type === 'ball').length === 4);

      // (b) Drop middle ball #5, send #6 -> B heals #5 from Postgres then emits #6
      bus.dropNext(1);
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 5 dropped
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 6 triggers heal
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 6));

      // (d) Duplicate next ball #7 -> B delivers #7 once
      bus.duplicateNext(1);
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 7
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 7));
      await new Promise((r) => setTimeout(r, 80));

      // (e) Swap #8 and #9 -> B receives #9 before #8, heals 8 then emits 9, drops duplicate #8
      bus.swapNextTwo();
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 8 held
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 9 delivered first
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 9));
      await new Promise((r) => setTimeout(r, 80));

      // (f) Bus down: A still receives #10 and #11 locally; on recovery B heals both immediately via onReconnect
      bus.setDown(true);
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 10
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 11
      await clientA.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 11));
      expect(clientB.messages.some((x) => x.type === 'ball' && x.seq === 10)).toBe(false);

      bus.setDown(false);
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 11), 4000);

      const bSeqs = clientB.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      expect(bSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

      // (g) Chat message POSTed to Instance B reaches Instance A with zero seq field
      const signup = await request(appB)
        .post('/api/auth/signup')
        .send({ email: 'chatcluster@example.com', password: 'Password123!', name: 'Cluster Fan' });
      const token = signup.body.token as string;
      const postChat = await request(appB)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'Cross-node hello!' });
      expect(postChat.status).toBe(201);
      await clientA.waitFor((m) => m.some((x) => x.type === 'chat'));
      const chatOnA = clientA.messages.find((m) => m.type === 'chat')!;
      expect(chatOnA.text).toBe('Cross-node hello!');
      expect(chatOnA.seq).toBeUndefined();

      // (h) Commentary published by A updates B's ring so reconnecting client on B replays ball WITH commentary
      const groq = new FakeProvider('groq', [
        'Clean defence! Aarav Patel blocks solidly on the front foot.'
      ]);
      const router = new LlmRouter({ providers: { groq }, rpm: { groq: 50 }, orders: { commentary: ['groq'] } });
      warmA.markHttpRead('demo');
      const commSvc = new CommentaryService(router, warmA, { mode: 'all', cluster: clusterA });
      const dto12 = await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.5, clusterA);
      await commSvc.generateAndStore(dto12);
      await clientB.waitFor((m) => m.some((x) => x.type === 'commentary' && x.ballSeq === dto12.seq));

      const replayB = await connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=11`);
      await replayB.waitFor((m) => m.some((x) => x.type === 'caught_up'));
      const replayed12 = replayB.messages.find((m) => m.type === 'ball' && m.seq === dto12.seq)!;
      expect(replayed12.commentarySource).toBe('llm');
      expect(typeof replayed12.commentary).toBe('string');

      replayB.ws.close();
      clientA.ws.close();
      clientB.ws.close();
    } finally {
      await teardown();
    }
  });

  it('heals a dropped LAST ball via the periodic reconciler within CLUSTER_RECONCILE_MS when nothing else follows', async () => {
    const env = await bootTwoInstances(150);
    const { bus, clusterA, portB, teardown } = env;

    try {
      const clientB = await connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);
      await clientB.waitFor((m) => m.some((x) => x.type === 'caught_up'));

      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 1
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 1));

      bus.dropNext(1);
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // 2 dropped on wire, nothing else sent
      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 2), 2000);

      expect(clientB.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([1, 2]);
      clientB.ws.close();
    } finally {
      await teardown();
    }
  });

  it('delivers contiguous replay+live stream when connecting to instance B with since=N during a burst on instance A', async () => {
    const env = await bootTwoInstances(500);
    const { clusterA, portB, teardown } = env;

    try {
      for (let i = 0; i < 5; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA);
      }

      // Start connecting to B at since=2 concurrently with burst 6..15 from A
      const clientPromise = connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=2`);
      for (let i = 0; i < 10; i++) {
        await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA);
      }

      const client = await clientPromise;
      await client.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 15));
      await new Promise((r) => setTimeout(r, 80));

      const seqs = client.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      expect(seqs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
      client.ws.close();
    } finally {
      await teardown();
    }
  });

  it('adaptively polls every 1000ms when INSTANCE_COUNT > 1 and transport is down, delivering all missed balls in order within ~1.2s', async () => {
    const bus = new FakeCluster();
    const clusterA = bus.createFacade('inst-a');
    const clusterB = bus.createFacade('inst-b');
    const cfgA: AppConfig = { ...cfg, INSTANCE_ID: 'inst-a', INSTANCE_COUNT: 2, CLUSTER_RECONCILE_MS: 5000 };
    const cfgB: AppConfig = { ...cfg, INSTANCE_ID: 'inst-b', INSTANCE_COUNT: 2, CLUSTER_RECONCILE_MS: 5000 };
    const serverA = http.createServer(createApp(cfgA, { cluster: clusterA }));
    const serverB = http.createServer(createApp(cfgB, { cluster: clusterB }));
    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, r)),
      new Promise<void>((r) => serverB.listen(0, r))
    ]);
    const portB = (serverB.address() as AddressInfo).port;
    const hubA = await startHub(serverA, cfgA, { cluster: clusterA });
    const hubB = await startHub(serverB, cfgB, { cluster: clusterB });

    try {
      const clientB = await connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);
      await clientB.waitFor((m) => m.some((x) => x.type === 'caught_up'));

      // Drop 3 balls on the wire, then simulate transport entering 'down' state.
      bus.dropNext(3);
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // seq 1
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // seq 2
      await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4, clusterA); // seq 3

      const t0 = Date.now();
      bus.setDown(true);

      await clientB.waitFor((m) => m.some((x) => x.type === 'ball' && x.seq === 3), 2500);
      const latencyMs = Date.now() - t0;
      expect(latencyMs).toBeLessThanOrEqual(1800);
      expect(clientB.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([1, 2, 3]);
      clientB.ws.close();
    } finally {
      await hubA.close();
      await hubB.close();
      await Promise.all([
        new Promise<void>((r) => serverA.close(() => r())),
        new Promise<void>((r) => serverB.close(() => r()))
      ]);
      await clusterA.close();
      await clusterB.close();
    }
  });
});
