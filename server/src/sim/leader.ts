/**
 * Leader election using a dedicated PostgreSQL Client and pg_try_advisory_lock(727001).
 * Guarantees only one instance runs the ball simulator loop and fails over cleanly if it dies.
 */
import { Client } from 'pg';
import { logger } from '../logger';

const SIM_LEADER_LOCK_ID = 727001;
const RETRY_INTERVAL_MS = 5000;

export class LeaderElector {
  private client: Client | null = null;
  private leader = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly databaseUrl: string) {}

  get isLeader(): boolean {
    return this.leader;
  }

  async tryAcquire(): Promise<boolean> {
    if (this.stopped) return false;
    if (this.leader && this.client) return true;

    try {
      if (!this.client) {
        const client = new Client({ connectionString: this.databaseUrl });
        client.on('error', (err) => {
          logger.error({ err }, 'Leader advisory lock connection errored; stepping down');
          this.handleDisconnect();
        });
        client.on('end', () => {
          if (!this.stopped && this.leader) {
            logger.warn('Leader advisory lock connection closed; stepping down');
          }
          this.handleDisconnect();
        });
        await client.connect();
        this.client = client;
      }

      const res = await this.client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS acquired',
        [SIM_LEADER_LOCK_ID]
      );
      const acquired = Boolean(res.rows[0]?.acquired);
      if (acquired && !this.leader) {
        this.leader = true;
        logger.info({ lockId: SIM_LEADER_LOCK_ID }, 'Acquired simulator leader lock');
      }
      return acquired;
    } catch (err) {
      logger.warn({ err }, 'Failed to acquire simulator leader lock');
      await this.cleanupClient();
      return false;
    }
  }

  start(): void {
    this.stopped = false;
    const poll = async (): Promise<void> => {
      if (this.stopped) return;
      if (!this.leader) {
        await this.tryAcquire();
      }
      if (!this.stopped && !this.leader) {
        this.retryTimer = setTimeout(() => {
          void poll();
        }, RETRY_INTERVAL_MS);
      }
    };
    void poll();
  }

  async release(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.client) {
      try {
        if (this.leader) {
          await this.client.query('SELECT pg_advisory_unlock($1)', [SIM_LEADER_LOCK_ID]);
        }
      } catch {
        // Ignore unlock errors on shutdown.
      }
      await this.cleanupClient();
    }
    this.leader = false;
  }

  private handleDisconnect(): void {
    this.leader = false;
    void this.cleanupClient();
    if (!this.stopped && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.tryAcquire();
      }, RETRY_INTERVAL_MS);
    }
  }

  private async cleanupClient(): Promise<void> {
    const c = this.client;
    this.client = null;
    this.leader = false;
    if (c) {
      try {
        await c.end();
      } catch {
        // Ignore close errors.
      }
    }
  }
}
