/**
 * Circular team or user monogram badge displaying uppercase initials with deterministic theme contrast.
 */
import { useTheme } from '../../theme/ThemeContext';
import { monogramColorsForName, teamInitials } from './monogramColor';

interface MonogramProps {
  name: string;
  size?: 'sm' | 'md' | 'lg';
  decorative?: boolean;
}

export function Monogram({ name, size = 'md', decorative = true }: MonogramProps) {
  const { resolvedTheme } = useTheme();
  const initials = teamInitials(name);
  const colors = monogramColorsForName(name, resolvedTheme);

  return (
    <span
      className={`monogram monogram-${size} display-num`}
      style={{
        backgroundColor: colors.backgroundHex,
        color: colors.foregroundHex,
        borderColor: colors.borderHex
      }}
      aria-hidden={decorative ? true : undefined}
      title={decorative ? undefined : name}
    >
      {initials}
    </span>
  );
}
