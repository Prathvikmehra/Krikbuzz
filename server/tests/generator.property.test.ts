/**
 * Property-based tests for the ball simulator over 300 seeded 10-over games.
 * Verifies cricket invariants (overs, wickets, strike rotation, bowler limits) and scoring tuning.
 */
import { describe, expect, it } from 'vitest';
import { isLegal, validateBallInput } from '../src/domain/ball';
import { computeMatchState } from '../src/domain/score';
import { BallInput } from '../src/domain/types';
import { generateBall, runsRunOnBall } from '../src/sim/generator';
import { battingOrderForGame, getSquad } from '../src/sim/squads';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sim/generator property tests', () => {
  it('simulates 300 complete 10-over games obeying all cricket and tuning invariants', () => {
    const oversLimit = 10;
    const totalGames = 300;
    let innings1RunSum = 0;
    let chaseWins = 0;

    for (let g = 1; g <= totalGames; g++) {
      const rng = mulberry32(1000 + g);
      const order = battingOrderForGame('Kalol Kings', 'Surat Strikers', g);
      const balls: BallInput[] = [];

      let state = computeMatchState(balls, { oversLimit, ...order });
      while (!state.gameComplete) {
        const next = generateBall(balls, { oversLimit, ...order }, rng);
        expect(validateBallInput(next)).toBeNull();
        balls.push(next);
        state = computeMatchState(balls, { oversLimit, ...order });
      }

      innings1RunSum += state.innings1.runs;
      if (state.result?.winner === order.battingSecond) {
        chaseWins += 1;
      }

      // Verify invariants per innings independently using a clean crease & bowler reducer.
      for (const inn of [1, 2] as const) {
        const innBalls = balls.filter((b) => b.innings === inn);
        const battingTeam = inn === 1 ? order.battingFirst : order.battingSecond;
        const squad = getSquad(battingTeam);

        const legalPerOver = new Map<number, number>();
        const bowlerOvers = new Map<string, Set<number>>();
        const dismissed = new Set<string>();
        let lastOverBowler: string | null = null;
        let lastOverNo = 0;

        let striker = squad.players[0].name;
        let nonStriker = squad.players[1].name;
        let nextIdx = 2;
        let legalCount = 0;

        for (const b of innBalls) {
          expect(dismissed.has(b.batter)).toBe(false);
          expect(dismissed.has(b.nonStriker)).toBe(false);
          expect(b.batter).toBe(striker);
          expect(b.nonStriker).toBe(nonStriker);

          const legal = isLegal(b.extraType);
          if (legal) {
            legalCount += 1;
            legalPerOver.set(b.over, (legalPerOver.get(b.over) ?? 0) + 1);
          }

          if (b.over !== lastOverNo) {
            if (lastOverBowler !== null) {
              expect(b.bowler).not.toBe(lastOverBowler);
            }
            lastOverBowler = b.bowler;
            lastOverNo = b.over;
          }

          if (!bowlerOvers.has(b.bowler)) {
            bowlerOvers.set(b.bowler, new Set());
          }
          bowlerOvers.get(b.bowler)!.add(b.over);

          if (runsRunOnBall(b) % 2 === 1) {
            [striker, nonStriker] = [nonStriker, striker];
          }

          if (b.wicket && b.playerOut) {
            dismissed.add(b.playerOut);
            if (nextIdx < squad.players.length) {
              const incoming = squad.players[nextIdx].name;
              nextIdx += 1;
              if (b.playerOut === striker) striker = incoming;
              else if (b.playerOut === nonStriker) nonStriker = incoming;
            }
          }

          if (legal && legalCount % 6 === 0) {
            [striker, nonStriker] = [nonStriker, striker];
          }
        }

        expect(dismissed.size).toBeLessThanOrEqual(10);
        for (const count of legalPerOver.values()) {
          expect(count).toBeLessThanOrEqual(6);
        }
        for (const oversSet of bowlerOvers.values()) {
          expect(oversSet.size).toBeLessThanOrEqual(oversLimit / 5);
        }
      }
    }

    const avgInnings1 = innings1RunSum / totalGames;
    const chaseWinRate = chaseWins / totalGames;

    expect(avgInnings1).toBeGreaterThanOrEqual(85);
    expect(avgInnings1).toBeLessThanOrEqual(110);
    expect(chaseWinRate).toBeGreaterThanOrEqual(0.35);
    expect(chaseWinRate).toBeLessThanOrEqual(0.5);
  });
});
