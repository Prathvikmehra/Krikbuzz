/**
 * Zero-network single-instance ClusterTransport used when REDIS_URL is unset and in default tests.
 * Keeps single-instance local latency untouched with no Redis dependencies.
 */
import { ClusterEnvelope } from './envelope';
import { ClusterTransport, TransportStatus } from './transport';

export class LocalTransport implements ClusterTransport {
  async publish(_env: ClusterEnvelope): Promise<void> {
    // Single-instance delivery uses local facade handlers directly.
  }

  subscribe(_handler: (env: ClusterEnvelope) => void): void {
    // No remote bus in single-instance mode.
  }

  async close(): Promise<void> {
    // Nothing to close.
  }

  status(): TransportStatus {
    return 'local';
  }
}
