/**
 * Native WebSocket hub for /ws?matchId=<id>&since=<seq>.
 * Handles gap-free replay via JOINING->LIVE transition, room broadcast from ballBus, heartbeats, and shutdown.
 */
import http from 'http';
import { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AppConfig } from '../config';
import { WarmMatchTracker } from '../commentary/warm';
import { ballBus } from '../domain/events';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { findMatchById } from '../matches/repo';
import { roomBus, RoomMessage } from '../rooms/roomBus';
import { MatchHistoryStore } from './history';
import { LiveBallMessage } from './protocol';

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
  isAlive: boolean;
  closed: boolean;
}

export interface WsHubController {
  close: () => Promise<void>;
  connectionCount: () => number;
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
  warmTracker?: WarmMatchTracker;
}

export async function startHub(
  server: http.Server,
  config: AppConfig,
  options: StartHubOptions = {}
): Promise<WsHubController> {
  const maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const warmTracker = options.warmTracker;
  const history = new MatchHistoryStore(config.WS_RING_SIZE);
  await history.preloadLiveMatches();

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

  const runConnectFlow = async (client: ClientConn, since: number | null): Promise<void> => {
    try {
      // Re-read match row AFTER entering JOINING room so no ball can slip between DB read and queue.
      const match = await findMatchById(client.matchId);
      if (client.closed || !match || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }

      const latestSeq = Number(match.last_seq);
      safeSend(
        client,
        JSON.stringify({
          type: 'hello',
          matchId: client.matchId,
          gameNo: match.current_game_no,
          latestSeq,
          serverTime: Date.now()
        })
      );

      if (since === null) {
        // Synchronous flush + switch with zero await so no ball interleaves before caught_up.
        let lastSent = latestSeq;
        for (const q of client.queue) {
          if (q.kind === 'ball') {
            if (q.seq > lastSent) {
              safeSend(client, q.json);
              lastSent = q.seq;
            }
          } else {
            safeSend(client, q.json);
          }
        }
        client.queue.length = 0;
        safeSend(client, JSON.stringify({ type: 'caught_up', latestSeq: lastSent }));
        client.state = 'LIVE';
        return;
      }

      if (since > latestSeq) {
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

      let lastSent = since;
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
        if (!safeSend(client, entry.json)) {
          return;
        }
        lastSent = entry.seq;
      }

      // Step 5: flush queued balls + caught_up + switch to LIVE in one synchronous block (no await).
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }
      for (const q of client.queue) {
        if (q.kind === 'ball') {
          if (q.seq > lastSent) {
            safeSend(client, q.json);
            lastSent = q.seq;
          }
        } else {
          safeSend(client, q.json);
        }
      }
      client.queue.length = 0;
      safeSend(
        client,
        JSON.stringify({
          type: 'caught_up',
          latestSeq: Math.max(latestSeq, lastSent)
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
      safeSend(client, item.json);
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

  const onBall = (dto: BallDto): void => {
    const msg: LiveBallMessage = { ...dto, emittedAt: Date.now() };
    const json = JSON.stringify(msg);
    history.onLiveBall(dto, json, msg);

    const room = rooms.get(dto.matchId);
    if (!room) return;

    const item: QueuedItem = { kind: 'ball', seq: dto.seq, json };
    for (const client of Array.from(room)) {
      enqueueOrSend(client, item);
    }
  };

  const onRoom = (matchId: string, message: RoomMessage): void => {
    if (message.type === 'commentary') {
      history.updateBallCommentary(message.matchId, message.ballSeq, message.text, message.source);
    }

    const room = rooms.get(matchId);
    if (!room) return;

    // Room events are serialized once and intentionally bypass the ball ring buffer.
    const item: QueuedItem = { kind: 'room', json: JSON.stringify(message) };
    for (const client of Array.from(room)) {
      enqueueOrSend(client, item);
    }
  };

  ballBus.onBall(onBall);
  roomBus.onRoom(onRoom);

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

  const close = async (): Promise<void> => {
    shuttingDown = true;
    clearInterval(hbTimer);
    clearInterval(statsTimer);
    ballBus.offBall(onBall);
    roomBus.offRoom(onRoom);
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
    connectionCount: () => allClients.size
  };
}
