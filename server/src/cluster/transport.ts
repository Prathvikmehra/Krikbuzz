/**
 * Transport contract implemented by LocalTransport, RedisTransport, and FakeCluster.
 * Decouples cluster event routing from single-node, Redis pub/sub, and unit-test buses.
 */
import { ClusterEnvelope } from './envelope';

export type TransportStatus = 'local' | 'connected' | 'down';

export interface ClusterTransport {
  publish(env: ClusterEnvelope): Promise<void>;
  subscribe(handler: (env: ClusterEnvelope) => void): void;
  onReconnect?: (cb: () => void) => void;
  onStatusChange?: (cb: (status: TransportStatus) => void) => () => void;
  close(): Promise<void>;
  status(): TransportStatus;
}
