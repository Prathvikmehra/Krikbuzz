/**
 * Native WebSocket hub for /ws?matchId=<id>&since=<seq>.
 * Receives balls & room messages solely via ClusterFacade, with serial gap healing and heartbeats.
 */
import http from 'http';
import { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { WarmTracker } from '../commentary/warm';
import { AppConfig } from '../config';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { findMatchById } from '../matches/repo';
import { invalidateLeaderboardCache } from '../predictions/repo';
import { RoomMessage } from '../rooms/roomBus';
import { MatchHealer } from './healer';
import { MatchHistoryStore } from './history';
import { RingEntry } from './ring';

const HEARTBEAT_MS = 15_000;
const STATS_MS = 30_000;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const MAX_JOIN_QUEUE = 1000;

type QueuedItem =
  | { kind: 'ball'; seq: number; json: string }
  | { kind: 'room'; json: string };

interface ClientConn {
  ws: WebSocket;
  matchId: string;
  state: 'JOINING' | 'LIVE';
  queue: QueuedItem[];
  lastSent: number;
  isAlive: boolean;
  closed: boolean;
}

export interface RoomStatusInfo {
  clients: number;
  ringLastSeq: number | null;
}

export interface WsHubStats {
  wsConnections: number;
  rooms: Record<string, RoomStatusInfo>;
}

export interface WsHubController {
  close: () => Promise<void>;
  connectionCount: () => number;
  getStats: () => WsHubStats;
  reconcileNow: () => Promise<void>;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string, body: string): void {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${body}`
    );
    socket.destroy();
  }
}

export interface StartHubOptions {
  maxBufferedBytes?: number;
  warmTracker?: WarmTracker;
  cluster?: ClusterFacade;
  reconcileMs?: number;
  reconcileStaleMs?: number;
  healRetryDelayMs?: number;
}

export async function startHub(
  server: http.Server,
  config: AppConfig,
  options: StartHubOptions = {}
): Promise<WsHubController> {
  const maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const warmTracker = options.warmTracker;
  const cluster = options.cluster ?? getCluster();
  const reconcileMs = options.reconcileMs ?? config.CLUSTER_RECONCILE_MS;
  const isDegradedMultiInstance = (): boolean =>
    config.INSTANCE_COUNT > 1 && cluster.status() !== 'connected';
  const getReconcileIntervalMs = (): number => {
    if (isDegradedMultiInstance()) {
      return Math.min(reconcileMs, 1000);
    }
    return reconcileMs;
  };
  const reconcileStaleMs =
    options.reconcileStaleMs ?? (reconcileMs < 3000 ? 0 : 3000);

  const history = new MatchHistoryStore(config.WS_RING_SIZE);
  const initialSeqs = await history.preloadLiveMatches();
  const healer = new MatchHealer(history, initialSeqs, {
    retryDelayMs: options.healRetryDelayMs ?? 500,
    staleMs: reconcileStaleMs
  });

  // Disable permessage-deflate so one pre-serialized JSON string fans out without per-socket zlib CPU cost.
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024
  });

  const rooms = new Map<string, Set<ClientConn>>();
  const allClients = new Set<ClientConn>();
  let shuttingDown = false;

  const removeClient = (client: ClientConn): void => {
    client.closed = true;
    allClients.delete(client);
    const room = rooms.get(client.matchId);
    if (room) {
      room.delete(client);
      warmTracker?.setRoomCount(client.matchId, room.size);
      if (room.size === 0) {
        rooms.delete(client.matchId);
      }
    }
  };

  const safeSend = (client: ClientConn, data: string): boolean => {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (client.ws.bufferedAmount > maxBufferedBytes) {
      logger.warn({ matchId: client.matchId }, 'Terminating slow WebSocket consumer');
      removeClient(client);
      client.ws.terminate();
      return false;
    }
    try {
      client.ws.send(data);
      return true;
    } catch {
      removeClient(client);
      try {
        client.ws.terminate();
      } catch {
        // Ignore terminate errors.
      }
      return false;
    }
  };

  const safeSendBall = (client: ClientConn, seq: number, json: string): boolean => {
    if (seq <= client.lastSent) {
      return true;
    }
    const sent = safeSend(client, json);
    if (sent) {
      client.lastSent = seq;
    }
    return sent;
  };

  const runConnectFlow = async (client: ClientConn, since: number | null): Promise<void> => {
    try {
      // Re-read match row AFTER entering JOINING room so no ball can slip between DB read and queue.
      const match = await findMatchById(client.matchId);
      if (client.closed || !match || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }

      const latestSeq = Number(match.last_seq);
      healer.ensureBaseline(client.matchId, latestSeq);
      safeSend(
        client,
        JSON.stringify({
          type: 'hello',
          matchId: client.matchId,
          gameNo: match.current_game_no,
          latestSeq,
          serverTime: Date.now(),
          instanceId: cluster.instanceId
        })
      );

      if (since === null) {
        // Synchronous flush + switch with zero await so no ball interleaves before caught_up.
        client.lastSent = latestSeq;
        for (const q of client.queue) {
          if (q.kind === 'ball') {
            safeSendBall(client, q.seq, q.json);
          } else {
            safeSend(client, q.json);
          }
        }
        client.queue.length = 0;
        safeSend(client, JSON.stringify({ type: 'caught_up', latestSeq: client.lastSent }));
        client.state = 'LIVE';
        return;
      }

      if (since > latestSeq) {
        client.lastSent = latestSeq;
        safeSend(client, JSON.stringify({ type: 'reset', latestSeq }));
        client.queue.length = 0;
        client.state = 'LIVE';
        return;
      }

      const missed = await history.getBallsSince(client.matchId, since, 5000);
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }

      client.lastSent = since;
      if (missed.length > 0 && missed[0].seq > since + 1) {
        safeSend(
          client,
          JSON.stringify({
            type: 'gap',
            fromSeq: since + 1,
            toSeq: missed[0].seq - 1
          })
        );
      }

      for (const entry of missed) {
        if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }
        if (!safeSendBall(client, entry.seq, entry.json)) {
          return;
        }
      }

      // Step 5: flush queued balls + caught_up + switch to LIVE in one synchronous block (no await).
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }
      for (const q of client.queue) {
        if (q.kind === 'ball') {
          safeSendBall(client, q.seq, q.json);
        } else {
          safeSend(client, q.json);
        }
      }
      client.queue.length = 0;
      safeSend(
        client,
        JSON.stringify({
          type: 'caught_up',
          latestSeq: Math.max(latestSeq, client.lastSent)
        })
      );
      client.state = 'LIVE';
    } catch (err) {
      logger.warn({ err, matchId: client.matchId }, 'WebSocket connect flow aborted');
      removeClient(client);
      try {
        client.ws.terminate();
      } catch {
        // Ignore.
      }
    }
  };

  const enqueueOrSend = (client: ClientConn, item: QueuedItem): void => {
    if (client.closed) return;
    if (client.state === 'LIVE') {
      if (item.kind === 'ball') {
        safeSendBall(client, item.seq, item.json);
      } else {
        safeSend(client, item.json);
      }
    } else {
      client.queue.push(item);
      if (client.queue.length > MAX_JOIN_QUEUE) {
        logger.warn({ matchId: client.matchId }, 'Closing WebSocket due to join queue overflow');
        removeClient(client);
        try {
          client.ws.close(1013, 'Try again later');
        } catch {
          client.ws.terminate();
        }
      }
    }
  };

  const emitBallEntry = (entry: RingEntry): void => {
    if (shuttingDown) return;
    const matchId = entry.dto?.matchId ?? JSON.parse(entry.json).matchId;
    const room = rooms.get(matchId);
    if (!room) return;

    const item: QueuedItem = { kind: 'ball', seq: entry.seq, json: entry.json };
    for (const client of Array.from(room)) {
      enqueueOrSend(client, item);
    }
  };

  const onBall = (dto: BallDto): void => {
    if (shuttingDown) return;
    void healer.ingestBall(dto, emitBallEntry).catch((err) => {
      logger.warn({ err, matchId: dto.matchId, seq: dto.seq }, 'Ball ingestion failed');
    });
  };

  const onRoom = (matchId: string, message: RoomMessage): void => {
    if (shuttingDown) return;

    if (message.type === 'commentary') {
      history.updateBallCommentary(message.matchId, message.ballSeq, message.text, message.source);
    } else if (message.type === 'over_scored' || message.type === 'leaderboard') {
      invalidateLeaderboardCache(matchId);
    }

    const room = rooms.get(matchId);
    if (!room) return;

    // Room events are serialized once and intentionally bypass the ball ring buffer.
    const item: QueuedItem = { kind: 'room', json: JSON.stringify(message) };
    for (const client of Array.from(room)) {
      enqueueOrSend(client, item);
    }
  };

  const offBall = cluster.onBall(onBall);
  const offRoom = cluster.onRoom(onRoom);
  cluster.onReconnect(() => {
    if (!shuttingDown) {
      void healer.reconcileAll(true, emitBallEntry);
    }
  });

  const onUpgrade = async (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> => {
    socket.on('error', () => {
      // Prevent uncaught socket errors during aborted handshakes.
    });

    if (shuttingDown) {
      rejectUpgrade(socket, 503, 'Service Unavailable', 'Server restarting');
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    let since: number | null = null;
    if (url.searchParams.has('since')) {
      const rawSince = url.searchParams.get('since') ?? '';
      if (!/^\d+$/.test(rawSince)) {
        rejectUpgrade(socket, 400, 'Bad Request', 'Invalid since parameter');
        return;
      }
      since = Number(rawSince);
    }

    const matchId = url.searchParams.get('matchId');
    if (!matchId) {
      rejectUpgrade(socket, 404, 'Not Found', 'Match not found');
      return;
    }

    if (allClients.size >= config.WS_MAX_CONNECTIONS) {
      rejectUpgrade(socket, 503, 'Service Unavailable', 'Too many connections');
      return;
    }

    try {
      const match = await findMatchById(matchId);
      if (socket.destroyed || shuttingDown) return;
      if (!match) {
        rejectUpgrade(socket, 404, 'Not Found', 'Match not found');
        return;
      }
      if (allClients.size >= config.WS_MAX_CONNECTIONS) {
        rejectUpgrade(socket, 503, 'Service Unavailable', 'Too many connections');
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => {
          // One misbehaving client must never crash the hub.
        });

        const client: ClientConn = {
          ws,
          matchId,
          state: 'JOINING',
          queue: [],
          lastSent: 0,
          isAlive: true,
          closed: false
        };

        // Register in room BEFORE reading any history so zero live balls can slip past.
        let room = rooms.get(matchId);
        if (!room) {
          room = new Set();
          rooms.set(matchId, room);
        }
        room.add(client);
        allClients.add(client);
        warmTracker?.setRoomCount(matchId, room.size);

        ws.on('pong', () => {
          client.isAlive = true;
        });

        ws.on('message', (raw) => {
          try {
            const text = typeof raw === 'string' ? raw : raw.toString('utf8');
            const parsed: unknown = JSON.parse(text);
            if (
              typeof parsed === 'object' &&
              parsed !== null &&
              (parsed as { type?: unknown }).type === 'ping'
            ) {
              safeSend(client, JSON.stringify({ type: 'pong', t: Date.now() }));
            }
          } catch {
            // Ignore malformed client frames.
          }
        });

        ws.on('close', () => {
          removeClient(client);
        });

        void runConnectFlow(client, since);
      });
    } catch (err) {
      logger.warn({ err, matchId }, 'Error during WebSocket upgrade');
      if (!socket.destroyed) {
        rejectUpgrade(socket, 500, 'Internal Server Error', 'Upgrade failed');
      }
    }
  };

  server.on('upgrade', onUpgrade);

  const hbTimer = setInterval(() => {
    const hbJson = JSON.stringify({ type: 'hb', t: Date.now() });
    for (const [matchId, room] of rooms.entries()) {
      if (room.size > 0) {
        warmTracker?.setRoomCount(matchId, room.size);
      }
    }
    for (const client of Array.from(allClients)) {
      if (!client.isAlive) {
        removeClient(client);
        client.ws.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        removeClient(client);
        client.ws.terminate();
        continue;
      }
      if (client.state === 'LIVE') {
        safeSend(client, hbJson);
      }
    }
  }, HEARTBEAT_MS);

  const statsTimer = setInterval(() => {
    const counts: Record<string, number> = {};
    for (const [matchId, room] of rooms.entries()) {
      counts[matchId] = room.size;
    }
    logger.info({ totalConnections: allClients.size, rooms: counts }, 'WebSocket hub stats');
  }, STATS_MS);

  let reconcileTimer: NodeJS.Timeout | null = null;
  const scheduleReconcile = (): void => {
    if (shuttingDown) return;
    if (reconcileTimer) clearTimeout(reconcileTimer);
    reconcileTimer = setTimeout(() => {
      if (shuttingDown) return;
      const degraded = isDegradedMultiInstance();
      void healer
        .reconcileAll(
          false,
          emitBallEntry,
          degraded ? (options.reconcileStaleMs ?? 0) : undefined
        )
        .finally(() => {
          scheduleReconcile();
        });
    }, getReconcileIntervalMs());
  };
  scheduleReconcile();

  const offStatus = cluster.onStatusChange(() => {
    if (!shuttingDown) {
      scheduleReconcile();
    }
  });

  const getStats = (): WsHubStats => {
    const roomStats: Record<string, RoomStatusInfo> = {};
    const matchIds = new Set<string>(['demo', ...rooms.keys()]);
    for (const id of matchIds) {
      const clients = rooms.get(id)?.size ?? 0;
      const ringLast = history.getRingLastSeq(id);
      if (clients > 0 || ringLast !== null) {
        roomStats[id] = {
          clients,
          ringLastSeq: ringLast ?? (healer.getLastSeq(id) || null)
        };
      }
    }
    return {
      wsConnections: allClients.size,
      rooms: roomStats
    };
  };

  const close = async (): Promise<void> => {
    shuttingDown = true;
    clearInterval(hbTimer);
    clearInterval(statsTimer);
    if (reconcileTimer) clearTimeout(reconcileTimer);
    offStatus();
    offBall();
    offRoom();
    server.off('upgrade', onUpgrade);

    for (const client of Array.from(allClients)) {
      try {
        client.ws.close(1001, 'server restarting');
      } catch {
        client.ws.terminate();
      }
    }

    const deadline = Date.now() + 2000;
    while (allClients.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }

    for (const client of Array.from(allClients)) {
      try {
        client.ws.terminate();
      } catch {
        // Ignore.
      }
      removeClient(client);
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  };

  return {
    close,
    connectionCount: () => allClients.size,
    getStats,
    reconcileNow: () => healer.reconcileAll(true, emitBallEntry)
  };
}
