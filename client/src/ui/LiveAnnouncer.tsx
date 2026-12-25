/**
 * Visually-hidden aria-live="polite" region announcing only major match and prediction events.
 * Announces wickets, over completions, innings ends, results, and scored user predictions.
 */
import { useEffect, useRef, useState } from 'react';
import { BallDto, MatchState } from '@domain/types';
import { InningsSummaryItem, PredictionItem } from '../api';

interface LiveAnnouncerProps {
  balls: BallDto[];
  matchState: MatchState | null;
  battingFirst: string;
  battingSecond: string;
  summaries?: InningsSummaryItem[];
  scoredPrediction?: PredictionItem | null;
  chatAnnouncement?: { text: string; key: number } | null;
}

export function LiveAnnouncer({
  balls,
  matchState,
  battingFirst,
  battingSecond,
  summaries = [],
  scoredPrediction,
  chatAnnouncement
}: LiveAnnouncerProps) {
  const [message, setMessage] = useState('');
  const lastSeqRef = useRef<number | null>(null);
  const lastAnnouncedPredIdRef = useRef<number | null>(null);
  const lastChatKeyRef = useRef<number>(0);
  const announcedSummariesRef = useRef<Set<string>>(new Set());
  const summaryInitRef = useRef(false);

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

    const active =
      latest.innings === 2 && matchState.innings2 ? matchState.innings2 : matchState.innings1;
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

  useEffect(() => {
    if (
      scoredPrediction &&
      scoredPrediction.status === 'scored' &&
      scoredPrediction.id !== lastAnnouncedPredIdRef.current
    ) {
      lastAnnouncedPredIdRef.current = scoredPrediction.id;
      setMessage(
        `Your prediction for over ${scoredPrediction.over} scored: +${scoredPrediction.points} points`
      );
    }
  }, [scoredPrediction]);

  useEffect(() => {
    if (chatAnnouncement && chatAnnouncement.key !== lastChatKeyRef.current) {
      lastChatKeyRef.current = chatAnnouncement.key;
      setMessage(chatAnnouncement.text);
    }
  }, [chatAnnouncement]);

  useEffect(() => {
    if (!summaryInitRef.current) {
      summaryInitRef.current = true;
      for (const s of summaries) {
        announcedSummariesRef.current.add(`${s.gameNo}-${s.innings}`);
      }
      return;
    }
    for (const s of summaries) {
      const key = `${s.gameNo}-${s.innings}`;
      if (!announcedSummariesRef.current.has(key)) {
        announcedSummariesRef.current.add(key);
        setMessage(s.headline);
      }
    }
  }, [summaries]);

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
