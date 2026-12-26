/**
 * In-process FakeCluster transport linking multiple ClusterFacade instances for deterministic tests.
 * Supports dropping, duplicating, delaying, swapping adjacent messages, and simulating bus outages.
 */
import { ClusterFacade } from '../../src/cluster/cluster';
import { ClusterEnvelope } from '../../src/cluster/envelope';
import { ClusterTransport, TransportStatus } from '../../src/cluster/transport';

interface NodeEndpoint {
  instanceId: string;
  handlers: Set<(env: ClusterEnvelope) => void>;
  reconnects: Set<() => void>;
  statusChanges: Set<(status: TransportStatus) => void>;
}

export class FakeCluster {
  private readonly nodes = new Map<string, NodeEndpoint>();
  private dropCount = 0;
  private dupCount = 0;
  private delayMs = 0;
  private swapPending = false;
  private heldForSwap: ClusterEnvelope | null = null;
  private down = false;

  createFacade(instanceId: string): ClusterFacade {
    const endpoint: NodeEndpoint = {
      instanceId,
      handlers: new Set(),
      reconnects: new Set(),
      statusChanges: new Set()
    };
    this.nodes.set(instanceId, endpoint);

    const transport: ClusterTransport = {
      publish: async (env: ClusterEnvelope) => {
        await this.dispatch(env);
      },
      subscribe: (handler) => {
        endpoint.handlers.add(handler);
      },
      onReconnect: (cb) => {
        endpoint.reconnects.add(cb);
      },
      onStatusChange: (cb) => {
        endpoint.statusChanges.add(cb);
        return () => {
          endpoint.statusChanges.delete(cb);
        };
      },
      close: async () => {
        endpoint.handlers.clear();
        endpoint.reconnects.clear();
        endpoint.statusChanges.clear();
        this.nodes.delete(instanceId);
      },
      status: (): TransportStatus => (this.down ? 'down' : 'connected')
    };

    return new ClusterFacade(instanceId, transport);
  }

  dropNext(n: number): void {
    this.dropCount += n;
  }

  duplicateNext(n: number): void {
    this.dupCount += n;
  }

  setDelay(ms: number): void {
    this.delayMs = Math.max(0, ms);
  }

  swapNextTwo(): void {
    this.swapPending = true;
    this.heldForSwap = null;
  }

  setDown(isDown: boolean): void {
    const wasDown = this.down;
    this.down = isDown;
    if (wasDown !== isDown) {
      const nextStatus: TransportStatus = isDown ? 'down' : 'connected';
      for (const node of this.nodes.values()) {
        for (const cb of node.statusChanges) {
          cb(nextStatus);
        }
      }
    }
    if (wasDown && !isDown) {
      for (const node of this.nodes.values()) {
        for (const cb of node.reconnects) {
          cb();
        }
      }
    }
  }

  private deliverRaw(env: ClusterEnvelope): void {
    const send = () => {
      for (const node of this.nodes.values()) {
        for (const h of node.handlers) {
          h(env);
        }
      }
    };

    if (this.delayMs > 0) {
      setTimeout(send, this.delayMs);
    } else {
      send();
    }
  }

  private async dispatch(env: ClusterEnvelope): Promise<void> {
    if (this.down) {
      throw new Error('FakeCluster is down');
    }
    if (this.dropCount > 0) {
      this.dropCount -= 1;
      return;
    }

    if (this.swapPending) {
      if (!this.heldForSwap) {
        this.heldForSwap = env;
        return;
      }
      const first = this.heldForSwap;
      this.heldForSwap = null;
      this.swapPending = false;
      // Deliver second message before the first to simulate out-of-order delivery.
      this.deliverRaw(env);
      this.deliverRaw(first);
      return;
    }

    this.deliverRaw(env);
    if (this.dupCount > 0) {
      this.dupCount -= 1;
      this.deliverRaw(env);
    }
  }
}
