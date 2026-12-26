/**
 * Memoized two-column delivery row displaying outcome chip + over.delivery on the left,
 * and ball description, WICKET/AI badges, and italic commentary on the right.
 */
import React from 'react';
import { BallDto } from '@domain/types';
import { chipLabel, describeBall } from '../format';
import { Badge, Chip, ChipTone, VisuallyHidden } from './kit';

interface BallRowProps {
  ball: BallDto;
  isNewLive?: boolean;
}

function rowToneClass(ball: BallDto): string {
  if (ball.wicket) return 'ball-row-wicket';
  if (ball.extraType !== null) return 'ball-row-extra';
  if (ball.runsBat === 4) return 'ball-row-four';
  if (ball.runsBat === 6) return 'ball-row-six';
  return '';
}

function rowChipTone(ball: BallDto): ChipTone {
  if (ball.wicket) return 'wicket';
  if (ball.extraType !== null) return 'extra';
  if (ball.runsBat === 4) return 'four';
  if (ball.runsBat === 6) return 'six';
  return 'neutral';
}

export const BallRow = React.memo(function BallRow({ ball, isNewLive = false }: BallRowProps) {
  const label = chipLabel(ball);
  const isDot = label === 'dot';
  const classes = ['ball-row', rowToneClass(ball), isNewLive ? 'ball-row-enter' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <li className={classes}>
      <div className="ball-left-col">
        <Chip round tone={rowChipTone(ball)}>
          {isDot ? (
            <>
              •<VisuallyHidden>dot ball</VisuallyHidden>
            </>
          ) : (
            label
          )}
        </Chip>
        <span className="ball-over tabular">
          {ball.over}.{ball.delivery}
        </span>
      </div>

      <div>
        <p className="ball-text">
          {ball.wicket ? (
            <Badge tone="live" style={{ marginRight: '8px' }}>
              WICKET
            </Badge>
          ) : null}
          {describeBall(ball)}
        </p>
        {ball.commentary ? (
          <p className="ball-commentary">
            {ball.commentarySource === 'llm' || ball.commentarySource === 'bank' ? (
              <Badge
                tone="ai"
                title="AI-written commentary"
                aria-label="AI-written commentary"
                style={{ marginRight: '6px' }}
              >
                AI
              </Badge>
            ) : null}
            {ball.commentary}
          </p>
        ) : null}
      </div>
    </li>
  );
});
