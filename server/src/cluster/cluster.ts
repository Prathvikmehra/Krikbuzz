/**
 * Single cluster pub/sub facade connecting application emitters to the WebSocket hub and transport.
 * Always delivers locally right away, ignores self-echoed envelopes, and never blocks on Redis outages.
 */
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { RoomMessage } from '../rooms/roomBus';
import { ClusterEnvelope } from './envelope';
import { LocalTransport } from './localTransport';
import { ClusterTransport, TransportStatus } from './transport';

export type BallListener = (dto: BallDto) => void;
export type RoomListener = (matchId: string, message: RoomMessage) => void;

export class ClusterFacade {
  private readonly ballListeners = new Set<BallListener>();
  private readonly roomListeners = new Set<RoomListener>();
  private readonly unsubTransport = () => {};

  constructor(
    public readonly instanceId: string,
    private readonly transport: ClusterTransport
  ) {
    this.transport.subscribe((env) => {
      // Ignore our own published messages echoed back over Redis pub/sub.
      if (env.origin === this.instanceId) {
        return;
      }
      if (env.kind === 'ball') {
        this.emitLocalBall(env.payload);
      } else {
        this.emitLocalRoom(env.matchId, env.payload);
      }
    });
  }

  private emitLocalBall(dto: BallDto): void {
    for (const listener of Array.from(this.ballListeners)) {
      try {
        listener(dto);
      } catch (err) {
        logger.warn({ err, matchId: dto.matchId, seq: dto.seq }, 'Cluster ball listener error');
      }
    }
  }

  private emitLocalRoom(matchId: string, message: RoomMessage): void {
    for (const listener of Array.from(this.roomListeners)) {
      try {
        listener(matchId, message);
      } catch (err) {
        logger.warn({ err, matchId, type: message.type }, 'Cluster room listener error');
      }
    }
  }

  publishBall(dto: BallDto): void {
    // Same-instance viewers receive immediately without waiting on Redis.
    this.emitLocalBall(dto);
    const env: ClusterEnvelope = {
      v: 1,
      origin: this.instanceId,
      kind: 'ball',
      matchId: dto.matchId,
      payload: dto
    };
    void this.transport.publish(env).catch((err) => {
      logger.warn({ err, matchId: dto.matchId, seq: dto.seq }, 'Cluster publishBall error');
    });
  }

  publishRoom(matchId: string, message: RoomMessage): void {
    this.emitLocalRoom(matchId, message);
    const env: ClusterEnvelope = {
      v: 1,
      origin: this.instanceId,
      kind: 'room',
      matchId,
      payload: message
    };
    void this.transport.publish(env).catch((err) => {
      logger.warn({ err, matchId, type: message.type }, 'Cluster publishRoom error');
    });
  }

  onBall(listener: BallListener): () => void {
    this.ballListeners.add(listener);
    return () => {
      this.ballListeners.delete(listener);
    };
  }

  onRoom(listener: RoomListener): () => void {
    this.roomListeners.add(listener);
    return () => {
      this.roomListeners.delete(listener);
    };
  }

  onReconnect(cb: () => void): void {
    this.transport.onReconnect?.(cb);
  }

  onStatusChange(cb: (status: TransportStatus) => void): () => void {
    return this.transport.onStatusChange?.(cb) ?? (() => {});
  }

  status(): TransportStatus {
    return this.transport.status();
  }

  async close(): Promise<void> {
    this.unsubTransport();
    await this.transport.close();
  }
}

let activeCluster = new ClusterFacade('local-default', new LocalTransport());

export function getCluster(): ClusterFacade {
  return activeCluster;
}

export function setCluster(cluster: ClusterFacade): void {
  activeCluster = cluster;
}
