/**
 * Accessible mechanical scoreboard-style RollingNumber displaying 0-9 digit columns with fixed width.
 * Exposes exact score text via VisuallyHidden while skipping roll transitions on first mount or reduced motion.
 */
import { useEffect, useRef } from 'react';
import { VisuallyHidden } from './kit';
import { buildRollingTokens } from './rollingDigits';

interface RollingNumberProps {
  value: string;
  className?: string;
}

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export function RollingNumber({ value, className }: RollingNumberProps) {
  const mountedRef = useRef(false);
  const animate = mountedRef.current;

  useEffect(() => {
    mountedRef.current = true;
  }, []);

  const tokens = buildRollingTokens(value);

  return (
    <span className={className ? `rolling-number ${className}` : 'rolling-number'}>
      <VisuallyHidden>{value}</VisuallyHidden>
      <span className="rolling-visual" aria-hidden="true">
        {tokens.map((tok) =>
          tok.kind === 'sep' ? (
            <span key={tok.key} className="rolling-sep">
              {tok.char}
            </span>
          ) : (
            <span key={tok.key} className="rolling-slot">
              <span
                className={`rolling-strip${animate ? ' rolling-strip-animate' : ''}`}
                style={{ transform: `translateY(${tok.offsetPct}%)` }}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="rolling-digit">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          )
        )}
      </span>
    </span>
  );
}
