/**
 * Hero scoreboard card showing batting team monogram, display score with live 600ms flash,
 * chase progress bar, 2-line latest ball ticker, and non-interactive 2.2s FOUR/SIX/WICKET bursts.
 */
import { forwardRef, useEffect, useRef, useState } from 'react';
import { BallDto, MatchState } from '@domain/types';
import { momentFor } from '../feed/moment';
import { CelebrationsEngine } from '../fx/engine';
import { useFx } from '../fx/FxContext';
import { detectHardwareConcurrency, triggerMomentHaptics } from '../fx/fxPreference';
import { MomentController, MomentState } from '../fx/momentController';
import { planMoment } from '../fx/planner';
import { chipLabel, describeBall } from '../format';
import { ConnectionStatus } from '../net/socket';
import { Badge, Chip, ChipTone, Monogram, VisuallyHidden } from './kit';
import { RollingNumber } from './RollingNumber';

interface MatchHeroProps {
  title: string;
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
  matchState: MatchState;
  balls: readonly BallDto[];
  gameNo: number;
  isSimulated: boolean;
  connectionStatus: ConnectionStatus;
  caughtUpCount: number;
}

function deliveryTone(ball: BallDto): ChipTone {
  if (ball.wicket) return 'wicket';
  if (ball.extraType !== null) return 'extra';
  if (ball.runsBat === 4) return 'four';
  if (ball.runsBat === 6) return 'six';
  return 'neutral';
}

function deliveryDisplay(ball: BallDto): { text: string; srText?: string } {
  const label = chipLabel(ball);
  if (label === 'dot') {
    return { text: '•', srText: 'dot ball' };
  }
  return { text: label };
}

export const MatchHero = forwardRef<HTMLElement, MatchHeroProps>(function MatchHero(
  {
    title,
    oversLimit,
    battingFirst,
    battingSecond,
    matchState,
    balls,
    gameNo,
    isSimulated,
    connectionStatus,
    caughtUpCount
  },
  ref
) {
  const isSecondInnings = matchState.innings2 !== null;
  const active = matchState.innings2 ?? matchState.innings1;
  const battingTeam = isSecondInnings ? battingSecond : battingFirst;
  const latestBall = balls.length > 0 ? balls[balls.length - 1] : null;

  const { canPlayEffects } = useFx();
  const canPlayRef = useRef(canPlayEffects);
  canPlayRef.current = canPlayEffects;

  const controllerRef = useRef<MomentController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new MomentController({
      isHidden: () =>
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
    });
  }

  const heroSectionRef = useRef<HTMLElement | null>(null);
  const engineRef = useRef<CelebrationsEngine | null>(null);

  const setMergedRef = (el: HTMLElement | null) => {
    heroSectionRef.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };

  const [momentState, setMomentState] = useState<MomentState>(() =>
    controllerRef.current!.getState()
  );
  const [flashing, setFlashing] = useState(false);

  const baselineReadyRef = useRef(false);
  const lastLiveSeqRef = useRef<number>(latestBall?.seq ?? 0);
  const lastScoreKeyRef = useRef<string>(`${active.runs}/${active.wickets}`);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!canPlayEffects || typeof document === 'undefined') {
      engineRef.current?.destroy();
      engineRef.current = null;
      return;
    }
    const engine = new CelebrationsEngine();
    engine.attach(document.body);
    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [canPlayEffects]);

  useEffect(() => {
    const ctrl = controllerRef.current!;
    const unsub = ctrl.subscribe(setMomentState);

    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        ctrl.dismiss();
        engineRef.current?.clear();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVisibility);
      ctrl.destroy();
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    // Never fire overlays or score flash on initial snapshot or while replaying ?since= history.
    if (connectionStatus !== 'live' || caughtUpCount === 0) {
      if (latestBall) {
        lastLiveSeqRef.current = Math.max(lastLiveSeqRef.current, latestBall.seq);
      }
      lastScoreKeyRef.current = `${active.runs}/${active.wickets}`;
      return;
    }

    if (!baselineReadyRef.current) {
      baselineReadyRef.current = true;
      lastLiveSeqRef.current = latestBall?.seq ?? 0;
      lastScoreKeyRef.current = `${active.runs}/${active.wickets}`;
      return;
    }

    const scoreKey = `${active.runs}/${active.wickets}`;
    if (scoreKey !== lastScoreKeyRef.current) {
      lastScoreKeyRef.current = scoreKey;
      setFlashing(true);
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        setFlashing(false);
      }, 600);
    }

    // Only trigger on a new seq so later commentary updates or non-moment balls cannot cancel the timer.
    if (latestBall && latestBall.seq > lastLiveSeqRef.current) {
      lastLiveSeqRef.current = latestBall.seq;
      const moment = momentFor(latestBall);
      if (moment) {
        const shown = controllerRef.current?.trigger(moment);
        if (shown && canPlayRef.current && engineRef.current) {
          const rect = heroSectionRef.current?.getBoundingClientRect();
          const heroCenter = rect
            ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
            : { x: window.innerWidth / 2, y: 180 };
          const plan = planMoment(
            moment,
            { width: window.innerWidth, height: window.innerHeight, heroCenter },
            Math.random,
            { hardwareConcurrency: detectHardwareConcurrency() }
          );
          engineRef.current.play(plan);
          triggerMomentHaptics(moment, true);
        }
      }
    }
  }, [latestBall, active.runs, active.wickets, connectionStatus, caughtUpCount]);

  let chaseRunsNeeded = 0;
  let chaseBallsLeft = 0;
  let chaseRrr = 0;
  let showChaseProgress = false;
  let firstInningsNote: string | null = null;

  if (!matchState.gameComplete && isSecondInnings && matchState.target !== null) {
    showChaseProgress = true;
    chaseRunsNeeded = Math.max(0, matchState.target - active.runs);
    chaseBallsLeft = Math.max(0, oversLimit * 6 - active.legalBalls);
    chaseRrr = chaseBallsLeft === 0 ? 0 : Math.round((chaseRunsNeeded / chaseBallsLeft) * 600) / 100;
  } else if (!matchState.gameComplete && !isSecondInnings && matchState.target !== null) {
    firstInningsNote = `${battingSecond} need ${matchState.target} to win in ${oversLimit} overs`;
  }

  const targetTotal = matchState.target ?? 1;
  const chasePct = Math.min(100, Math.round((active.runs / Math.max(1, targetTotal)) * 100));
  const latestChip = latestBall ? deliveryDisplay(latestBall) : null;

  return (
    <section ref={setMergedRef} className="slab hero-card" aria-label="Scoreboard">
      <div className="hero-row-top">
        <span className="label-caps muted">
          {title}
          {isSimulated ? ` · Game #${gameNo}` : ''}
        </span>
        <div className="hero-meta-badges">
          {matchState.gameComplete ? (
            <Badge tone="neutral" className="slab-pill">
              Final
            </Badge>
          ) : (
            <Badge tone="live" pulse>
              LIVE
            </Badge>
          )}
          <Badge tone="neutral" className="slab-pill">
            Innings {matchState.currentInnings}
          </Badge>
        </div>
      </div>

      <div className="hero-main-grid">
        <div>
          <div className="hero-team-line">
            <Monogram name={battingTeam} size="md" decorative />
            <h1 className="hero-team-name">{battingTeam}</h1>
          </div>

          <div className="hero-score-line">
            <RollingNumber
              value={`${active.runs}/${active.wickets}`}
              className={`score-main hero-score-value${flashing ? ' hero-score-flash' : ''}`}
            />
            <span className="hero-overs tabular">
              ({active.overs}/{oversLimit})
            </span>
          </div>

          <div className="hero-subscore">
            <Chip tone="neutral" className="slab-pill tabular">
              CRR {active.runRate.toFixed(2)}
            </Chip>
            {matchState.innings2 ? (
              <span className="muted tabular">
                {battingFirst} {matchState.innings1.runs}/{matchState.innings1.wickets} (
                {matchState.innings1.overs})
              </span>
            ) : null}
          </div>
        </div>

        <div>
          {showChaseProgress && matchState.target !== null ? (
            <div className="hero-chase-box">
              <div
                className="chase-progress-track"
                role="progressbar"
                aria-label="Chase target progress"
                aria-valuemin={0}
                aria-valuemax={matchState.target}
                aria-valuenow={Math.min(matchState.target, active.runs)}
                aria-valuetext={`${active.runs} of ${matchState.target} target runs (${chasePct}%)`}
              >
                <div className="chase-progress-fill" style={{ width: `${chasePct}%` }} />
              </div>
              <p className="hero-chase-text tabular">
                Need {chaseRunsNeeded} from {chaseBallsLeft}{' '}
                {chaseBallsLeft === 1 ? 'ball' : 'balls'} · RRR {chaseRrr.toFixed(2)}
              </p>
            </div>
          ) : firstInningsNote ? (
            <div className="hero-chase-box">
              <p className="hero-chase-text tabular">{firstInningsNote}</p>
            </div>
          ) : null}

          {matchState.gameComplete && matchState.result ? (
            <div className="result-banner">{matchState.result.text}</div>
          ) : null}
        </div>
      </div>

      <div className="hero-ticker">
        {latestBall && latestChip ? (
          <>
            <Chip round tone={deliveryTone(latestBall)}>
              {latestChip.text}
              {latestChip.srText ? <VisuallyHidden>{latestChip.srText}</VisuallyHidden> : null}
            </Chip>
            <p key={latestBall.seq} className="hero-ticker-text">
              {latestBall.commentarySource === 'llm' || latestBall.commentarySource === 'bank' ? (
                <Badge
                  tone="ai"
                  title="AI-written commentary"
                  aria-label="AI-written commentary"
                  style={{ marginRight: '6px' }}
                >
                  AI
                </Badge>
              ) : null}
              {latestBall.commentary ?? describeBall(latestBall)}
            </p>
          </>
        ) : (
          <p className="hero-ticker-text muted">Waiting for the opening delivery...</p>
        )}
      </div>

      {momentState.status === 'showing' ? (
        <div
          key={momentState.startedAt}
          className={`moment-burst moment-burst-${momentState.kind}`}
          aria-hidden="true"
        >
          <span className="moment-stamp">{momentState.kind.toUpperCase()}!</span>
        </div>
      ) : null}
    </section>
  );
});
