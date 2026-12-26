/**
 * Semantic status pill supporting live (with optional broadcast dot), neutral, ai, success, and warn variants.
 * Always displays text alongside colour so status is never communicated by colour alone.
 */
import type { HTMLAttributes, ReactNode } from 'react';

export type BadgeTone = 'live' | 'neutral' | 'ai' | 'success' | 'warn';

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  pulse?: boolean;
  children: ReactNode;
}

const TONE_CLASS: Record<BadgeTone, string> = {
  live: 'badge-live',
  neutral: 'badge-neutral',
  ai: 'badge-ai',
  success: 'badge-accent',
  warn: 'badge-warn'
};

export function Badge({
  tone = 'neutral',
  pulse = false,
  className,
  children,
  ...rest
}: BadgeProps) {
  const classes = ['badge', TONE_CLASS[tone], className ?? ''].filter(Boolean).join(' ');
  return (
    <span className={classes} {...rest}>
      {pulse ? <span className="live-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
