/**
 * Tree-shaken Lucide icon wrapper with a consistent 20px default size and safe accessibility defaults.
 * Marks decorative icons aria-hidden unless an explicit accessible label is supplied.
 */
import type { LucideIcon } from 'lucide-react';

interface IconProps {
  icon: LucideIcon;
  size?: number;
  label?: string;
  className?: string;
}

export function Icon({ icon: LucideGlyph, size = 20, label, className }: IconProps) {
  return (
    <LucideGlyph
      size={size}
      strokeWidth={2}
      className={className ? `ui-icon ${className}` : 'ui-icon'}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
    />
  );
}
