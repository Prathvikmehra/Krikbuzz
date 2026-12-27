/**
 * Drift-corrected background simulator loop driven by leader election with an auto-resume watchdog.
 * Advances running simulated matches at SIM_INTERVAL_MS and unpauses stuck demos past SIM_STOP_MAX_SECONDS.
 */
import { recordAdminAudit } from '../admin/audit';
import { AppConfig } from '../config';
import { query } from '../db';
import { logger } from '../logger';
import { advanceMatch } from './advance';
import { LeaderElector } from './leader';

export interface SimulatorController {
  stop: () => Promise<void>;
  isLeader: () => boolean;
}

export async function runDemoWatchdogStep(
  pausedSinceByMatch: Map<string, number>,
  nowMs: number,
  maxPausedSeconds: number
): Promise<string[]> {
  const maxPausedMs = Math.max(1, maxPausedSeconds) * 1000;
  const res = await query<{ id: string; sim_running: boolean }>(
    'SELECT id, sim_running FROM matches WHERE is_simulated = true'
  );
  const resumed: string[] = [];

  for (const row of res.rows) {
    if (row.sim_running) {
      pausedSinceByMatch.delete(row.id);
      continue;
    }
    const pausedAt = pausedSinceByMatch.get(row.id);
    if (pausedAt === undefined) {
      pausedSinceByMatch.set(row.id, nowMs);
      continue;
    }
    if (nowMs - pausedAt > maxPausedMs) {
      await query(
        'UPDATE matches SET sim_running = true, sim_paused_at = NULL WHERE id = $1 AND is_simulated = true AND sim_running = false',
        [row.id]
      );
      pausedSinceByMatch.delete(row.id);
      resumed.push(row.id);
      logger.warn({ matchId: row.id, maxPausedSeconds }, 'demo auto-resumed');
      try {
        await recordAdminAudit({
          adminId: null,
          adminName: 'system',
          action: 'watchdog_auto_resume',
          params: { matchId: row.id, maxPausedSeconds }
        });
      } catch (err) {
        logger.warn({ err, matchId: row.id }, 'Failed to record watchdog auto-resume audit');
      }
    }
  }

  return resumed;
}

export function startSimulatorLoop(
  config: AppConfig,
  options: { now?: () => number } = {}
): SimulatorController {
  const nowFn = options.now ?? Date.now;
  const pausedSinceByMatch = new Map<string, number>();
  const elector = new LeaderElector(config.DATABASE_URL);
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let inFlight = false;
  let nextAt = nowFn() + config.SIM_INTERVAL_MS;

  elector.start();

  const tick = async (): Promise<void> => {
    if (stopped) return;

    if (elector.isLeader && !inFlight) {
      inFlight = true;
      try {
        await runDemoWatchdogStep(pausedSinceByMatch, nowFn(), config.SIM_STOP_MAX_SECONDS);
        const res = await query<{ id: string }>(
          'SELECT id FROM matches WHERE is_simulated = true AND sim_running = true'
        );
        for (const row of res.rows) {
          const dto = await advanceMatch(row.id, config.RETAIN_GAMES);
          logger.info(
            {
              matchId: dto.matchId,
              gameNo: dto.gameNo,
              seq: dto.seq,
              innings: dto.innings,
              over: `${dto.over}.${dto.delivery}`,
              runs: dto.totalRuns,
              wicket: dto.wicket,
              score: `${dto.score.runs}/${dto.score.wickets} (${dto.score.overs})`
            },
            'Simulated ball'
          );
        }
      } catch (err) {
        logger.error({ err }, 'Simulator tick failed; will retry next interval');
      } finally {
        inFlight = false;
      }
    }

    if (stopped) return;

    // Drift-corrected scheduling: advance nextAt by one interval, resetting if >5 intervals behind.
    const now = nowFn();
    nextAt += config.SIM_INTERVAL_MS;
    if (now - nextAt > 5 * config.SIM_INTERVAL_MS) {
      nextAt = now + config.SIM_INTERVAL_MS;
    }
    const delay = Math.max(0, nextAt - now);
    timer = setTimeout(() => {
      void tick();
    }, delay);
  };

  timer = setTimeout(() => {
    void tick();
  }, config.SIM_INTERVAL_MS);

  return {
    isLeader: () => elector.isLeader,
    stop: async () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await elector.release();
    }
  };
}
