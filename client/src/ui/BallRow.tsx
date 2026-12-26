/**
 * Memoized single-ball row for the live feed.
 * Displays over.ball, human description, wicket badge, and grounded commentary with an AI tag when LLM-written.
 */
import React from 'react';
import { BallDto } from '@domain/types';
import { describeBall } from '../format';

interface BallRowProps {
  ball: BallDto;
}

export const BallRow = React.memo(function BallRow({ ball }: BallRowProps) {
  return (
    <li className={`ball-row${ball.wicket ? ' ball-row-wicket' : ''}`}>
      <span className="ball-over tabular">
        {ball.over}.{ball.delivery}
      </span>
      <div>
        <p className="ball-text">
          {ball.wicket ? (
            <span className="badge badge-live" style={{ marginRight: '0.45rem' }}>
              WICKET
            </span>
          ) : null}
          {describeBall(ball)}
        </p>
        {ball.commentary ? (
          <p className="ball-commentary">
            {ball.commentarySource === 'llm' || ball.commentarySource === 'bank' ? (
              <span
                className="badge badge-ai"
                title="AI-written commentary"
                aria-label="AI-written commentary"
                style={{ marginRight: '0.4rem' }}
              >
                AI
              </span>
            ) : null}
            {ball.commentary}
          </p>
        ) : null}
      </div>
    </li>
  );
});
