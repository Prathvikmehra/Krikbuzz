/**
 * Reusable surface container card respecting the Night Match radius, border, and light/dark elevation tokens.
 */
import type { HTMLAttributes, ReactNode } from 'react';

export type CardVariant = 'default' | 'elevated' | 'inset';

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'section' | 'article' | 'div';
  variant?: CardVariant;
  children: ReactNode;
}

export function Card({
  as: Tag = 'section',
  variant = 'default',
  className,
  children,
  ...rest
}: CardProps) {
  const classes = ['card', variant !== 'default' ? `card-${variant}` : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <Tag className={classes} {...rest}>
      {children}
    </Tag>
  );
}
