/**
 * Drift-corrected background simulator loop driven by leader election.
 * Advances all running simulated matches at SIM_INTERVAL_MS without crashing on transient errors.
 */
import { AppConfig } from '../config';
import { query } from '../db';
import { logger } from '../logger';
import { advanceMatch } from './advance';
import { LeaderElector } from './leader';

export interface SimulatorController {
  stop: () => Promise<void>;
  isLeader: () => boolean;
}

export function startSimulatorLoop(config: AppConfig): SimulatorController {
  const elector = new LeaderElector(config.DATABASE_URL);
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let inFlight = false;
  let nextAt = Date.now() + config.SIM_INTERVAL_MS;

  elector.start();

  const tick = async (): Promise<void> => {
    if (stopped) return;

    if (elector.isLeader && !inFlight) {
      inFlight = true;
      try {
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
    const now = Date.now();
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
