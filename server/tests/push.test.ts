/**
 * Pure unit tests for Web Push wicket notification payload construction and disabled config checks.
 * Verifies payload fields strictly mirror BallDto values with zero commentary text or invented facts.
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { BallDto } from '../src/domain/types';
import { PushService } from '../src/push/service';
import { buildWicketPayload } from '../src/push/types';

function makeWicketBall(overrides: Partial<BallDto> = {}): BallDto {
  return {
    type: 'ball',
    seq: 18,
    matchId: 'demo',
    gameNo: 3,
    innings: 2,
    over: 4,
    delivery: 2,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    totalRuns: 0,
    wicket: true,
    wicketKind: 'caught',
    playerOut: 'Aarav Patel',
    commentary: 'Should never appear inside push payload!',
    commentarySource: 'llm',
    ts: '2026-12-26T00:00:00.000Z',
    score: { runs: 48, wickets: 3, legalBalls: 20, overs: '3.2', runRate: 14.4 },
    ...overrides
  };
}

describe('push/payload & disabled mode', () => {
  it('builds wicket payload strictly from BallDto fields without commentary text', () => {
    const ball = makeWicketBall();
    const payload = buildWicketPayload(ball);
    expect(payload).toEqual({
      title: 'Wicket!',
      body: 'Aarav Patel out (caught), bowler Meet Pandya. 48/3 after 3.2 overs',
      url: '/#/match/demo',
      tag: 'wicket-demo'
    });
    expect(payload.body).not.toContain('Should never appear');

    // Run-out of non-striker uses playerOut
    const runOut = makeWicketBall({ wicketKind: 'runout', playerOut: 'Devansh Shah' });
    expect(buildWicketPayload(runOut).body).toBe(
      'Devansh Shah out (runout), bowler Meet Pandya. 48/3 after 3.2 overs'
    );
  });

  it('keeps push disabled when any VAPID env var is missing', () => {
    const cfgMissing = loadConfig({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/dev',
      JWT_SECRET: 'secret-key-with-more-than-32-characters',
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: ''
    });
    const svc = new PushService(cfgMissing);
    expect(svc.getConfig()).toEqual({ enabled: false, publicKey: null });
  });
});
