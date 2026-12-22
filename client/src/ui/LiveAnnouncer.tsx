/**
 * Visually-hidden aria-live="polite" region announcing only major match events.
 * Announces wickets, end-of-over summaries, end of innings, and results without spamming every ball.
 */
import { useEffect, useRef, useState } from 'react';
import { BallDto, MatchState } from '@domain/types';

interface LiveAnnouncerProps {
  balls: BallDto[];
  matchState: MatchState | null;
  battingFirst: string;
  battingSecond: string;
}

export function LiveAnnouncer({
  balls,
  matchState,
  battingFirst,
  battingSecond
}: LiveAnnouncerProps) {
  const [message, setMessage] = useState('');
  const lastSeqRef = useRef<number | null>(null);

  useEffect(() => {
    if (!matchState || balls.length === 0) {
      lastSeqRef.current = null;
      return;
    }

    const latest = balls[balls.length - 1];
    // Skip announcing historical balls loaded on initial snapshot.
    if (lastSeqRef.current === null) {
      lastSeqRef.current = latest.seq;
      return;
    }
    if (latest.seq <= lastSeqRef.current) {
      return;
    }
    lastSeqRef.current = latest.seq;

    const active = latest.innings === 2 && matchState.innings2 ? matchState.innings2 : matchState.innings1;
    const battingTeam = latest.innings === 2 ? battingSecond : battingFirst;
    const parts: string[] = [];

    if (latest.wicket) {
      parts.push(
        `Wicket: ${latest.playerOut ?? latest.batter}, ${latest.wicketKind ?? 'out'}. ${battingTeam} ${active.runs} for ${active.wickets}.`
      );
    }

    if (latest.legal && active.legalBalls > 0 && active.legalBalls % 6 === 0) {
      const overRuns = balls
        .filter((b) => b.innings === latest.innings && b.over === latest.over)
        .reduce((sum, b) => sum + b.totalRuns, 0);
      parts.push(`Over ${latest.over} complete, ${overRuns} runs.`);
    }

    if (active.status !== 'in_progress' && !matchState.gameComplete) {
      parts.push(
        `End of innings ${latest.innings}: ${battingTeam} ${active.runs} for ${active.wickets} in ${active.overs} overs.`
      );
    }

    if (matchState.gameComplete && matchState.result) {
      parts.push(matchState.result.text);
    }

    if (parts.length > 0) {
      setMessage(parts.join(' '));
    }
  }, [balls, matchState, battingFirst, battingSecond]);

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
