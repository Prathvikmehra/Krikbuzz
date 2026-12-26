/**
 * Slim status banner/toast component announcing updates or offline state in a polite live region.
 */
import type { ReactNode } from 'react';

interface ToastBannerProps {
  tone?: 'info' | 'warn';
  className?: string;
  children: ReactNode;
}

export function ToastBanner({ tone = 'info', className, children }: ToastBannerProps) {
  const classes = ['toast-banner', `toast-banner-${tone}`, className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} role="status" aria-live="polite">
      {children}
    </div>
  );
}
