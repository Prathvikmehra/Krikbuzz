/**
 * Empty state card with a minimalist inline SVG cricket-stumps illustration and clear helper copy.
 */
interface EmptyStateProps {
  message: string;
}

export function EmptyState({ message }: EmptyStateProps) {
  return (
    <div className="card empty-state">
      <svg
        width="44"
        height="36"
        viewBox="0 0 44 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="stumps-svg"
      >
        <line x1="12" y1="8" x2="12" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="22" y1="8" x2="22" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="32" y1="8" x2="32" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="11" y1="6.5" x2="21.5" y2="6.5" stroke="var(--brand)" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="22.5" y1="6.5" x2="33" y2="6.5" stroke="var(--brand)" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      <p className="muted" style={{ margin: 0 }}>
        {message}
      </p>
    </div>
  );
}
