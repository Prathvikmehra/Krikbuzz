/**
 * Compact sticky scorebar displayed beneath the app bar once MatchHero scrolls out of view.
 * Non-focusable and aria-hidden so screen readers rely exclusively on the hero and LiveAnnouncer.
 */
import { MatchState } from '@domain/types';
import { teamInitials } from './kit';

interface MiniScorebarProps {
  visible: boolean;
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
  matchState: MatchState;
}

export function MiniScorebar({
  visible,
  oversLimit,
  battingFirst,
  battingSecond,
  matchState
}: MiniScorebarProps) {
  if (!visible) return null;

  const isSecond = matchState.innings2 !== null;
  const active = matchState.innings2 ?? matchState.innings1;
  const teamShort = teamInitials(isSecond ? battingSecond : battingFirst);

  let tailText = `CRR ${active.runRate.toFixed(2)}`;
  if (!matchState.gameComplete && isSecond && matchState.target !== null) {
    const needed = Math.max(0, matchState.target - active.runs);
    const ballsLeft = Math.max(0, oversLimit * 6 - active.legalBalls);
    tailText = `Need ${needed} (${ballsLeft})`;
  } else if (matchState.gameComplete && matchState.result) {
    tailText = matchState.result.text;
  }

  return (
    <div className="mini-scorebar tabular" aria-hidden="true">
      <span className="display-num" style={{ fontSize: '1.05rem', fontWeight: 700 }}>
        {teamShort} {active.runs}/{active.wickets} · {active.overs} ov
      </span>
      <span className="muted" style={{ fontSize: '0.86rem' }}>
        {tailText}
      </span>
    </div>
  );
}
