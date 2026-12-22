/**
 * Resilient WebSocket connection manager with full-jitter backoff, 35s watchdog, and mobile wakeups.
 * Connects with ?since=<lastSeq> and notifies the feed hook on reset, gap, or status transitions.
 */
import { BallDto } from '@domain/types';
import { nextBackoffDelay, STABLE_CONNECTION_MS } from './backoff';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export type WsIncomingMessage =
  | { type: 'hello'; matchId: string; gameNo: number; latestSeq: number; serverTime: number }
  | (BallDto & { emittedAt: number })
  | { type: 'caught_up'; latestSeq: number }
  | { type: 'reset'; latestSeq: number }
  | { type: 'gap'; fromSeq: number; toSeq: number }
  | { type: 'hb'; t: number }
  | { type: 'pong'; t: number };

export interface MatchSocketOptions {
  matchId: string;
  getSince: () => number;
  onBall: (dto: BallDto) => void;
  onNeedsResync: () => void;
  onStatus: (status: ConnectionStatus) => void;
}

const WATCHDOG_MS = 35_000;

export class MatchSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private disposed = false;
  private reconnectTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private stableTimer: number | null = null;
  private hasConnectedOnce = false;

  constructor(private readonly opts: MatchSocketOptions) {
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    document.addEventListener('visibilitychange', this.handleVisibility);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.opts.onStatus('offline');
    } else {
      this.connect();
    }
  }

  reconnectNow(): void {
    if (this.disposed) return;
    this.clearReconnectTimer();
    this.closeCurrentSocket();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.opts.onStatus('offline');
      return;
    }
    this.connect();
  }

  dispose(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.clearWatchdog();
    this.clearStableTimer();
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.closeCurrentSocket();
  }

  private handleOnline = (): void => {
    if (this.disposed) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.reconnectNow();
    }
  };

  private handleOffline = (): void => {
    if (this.disposed) return;
    this.clearReconnectTimer();
    this.clearWatchdog();
    this.clearStableTimer();
    this.closeCurrentSocket();
    this.opts.onStatus('offline');
  };

  private handleVisibility = (): void => {
    if (this.disposed) return;
    if (document.visibilityState === 'visible') {
      if (!this.ws || (this.ws.readyState !== WebSocket.OPEN && this.ws.readyState !== WebSocket.CONNECTING)) {
        this.reconnectNow();
      }
    }
  };

  private connect(): void {
    if (this.disposed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.opts.onStatus('offline');
      return;
    }

    this.opts.onStatus(this.hasConnectedOnce ? 'reconnecting' : 'connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const since = this.opts.getSince();
    const url = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(
      this.opts.matchId
    )}&since=${since}`;

    const ws = new WebSocket(url);
    this.ws = ws;
    this.resetWatchdog();

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) return;
      this.resetWatchdog();
      this.clearStableTimer();
      this.stableTimer = window.setTimeout(() => {
        this.attempt = 0;
      }, STABLE_CONNECTION_MS);
    };

    ws.onmessage = (event) => {
      if (this.disposed || this.ws !== ws) return;
      this.resetWatchdog();
      try {
        const msg = JSON.parse(String(event.data)) as WsIncomingMessage;
        switch (msg.type) {
          case 'ball':
            this.opts.onBall(msg);
            break;
          case 'caught_up':
            this.hasConnectedOnce = true;
            this.opts.onStatus('live');
            break;
          case 'reset':
          case 'gap':
            this.opts.onNeedsResync();
            break;
          case 'hello':
          case 'hb':
          case 'pong':
            break;
        }
      } catch {
        // Ignore malformed server payload.
      }
    };

    ws.onerror = () => {
      // Close event handles reconnect scheduling.
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      this.clearWatchdog();
      this.clearStableTimer();
      if (this.disposed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.opts.onStatus('offline');
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    this.opts.onStatus('reconnecting');
    const delay = nextBackoffDelay(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private resetWatchdog(): void {
    this.clearWatchdog();
    this.watchdogTimer = window.setTimeout(() => {
      if (this.disposed) return;
      this.closeCurrentSocket();
      this.scheduleReconnect();
    }, WATCHDOG_MS);
  }

  private closeCurrentSocket(): void {
    if (this.ws) {
      const target = this.ws;
      this.ws = null;
      try {
        target.close();
      } catch {
        // Ignore close error.
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer !== null) {
      window.clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }
}
