/**
 * Visually hidden span keeping descriptive text available exclusively to screen readers.
 */
import type { ReactNode } from 'react';

export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}
