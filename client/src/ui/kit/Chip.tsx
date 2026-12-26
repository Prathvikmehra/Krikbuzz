/**
 * Compact delivery and feature chip with explicit foreground text across neutral and match outcome tones.
 * Supports circular over-strip delivery tokens as well as pill feature tags.
 */
import type { HTMLAttributes, ReactNode } from 'react';

export type ChipTone = 'neutral' | 'four' | 'six' | 'wicket' | 'extra' | 'brand' | 'gold';

interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: ChipTone;
  round?: boolean;
  children: ReactNode;
}

const CHIP_TONE_CLASS: Record<ChipTone, string> = {
  neutral: 'chip-neutral',
  four: 'chip-four',
  six: 'chip-six',
  wicket: 'chip-wicket',
  extra: 'chip-extra',
  brand: 'chip-brand',
  gold: 'chip-gold'
};

export function Chip({
  tone = 'neutral',
  round = false,
  className,
  children,
  ...rest
}: ChipProps) {
  const classes = [
    'chip',
    CHIP_TONE_CLASS[tone],
    round ? 'chip-round' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <span className={classes} {...rest}>
      {children}
    </span>
  );
}
