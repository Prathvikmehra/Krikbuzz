/**
 * Error card with a knocked-bail stumps illustration, accessible 44px Retry action, and optional Home link.
 */
interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  showHomeLink?: boolean;
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  showHomeLink = false
}: ErrorStateProps) {
  return (
    <section className="card error-state" role="alert">
      <svg
        width="48"
        height="36"
        viewBox="0 0 48 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="stumps-svg stumps-svg-broken"
      >
        <line x1="12" y1="10" x2="10" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="22" y1="9" x2="22" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="32" y1="11" x2="35" y2="33" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="6" y1="4.5" x2="16" y2="8.5" stroke="var(--live)" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="28" y1="8.5" x2="39" y2="4.5" stroke="var(--live)" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      <h2 style={{ margin: '0.4rem 0 0.25rem' }}>{title}</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {message}
      </p>
      <div className="error-actions">
        {onRetry ? (
          <button type="button" className="ui-btn ui-btn-primary" onClick={onRetry}>
            Retry
          </button>
        ) : null}
        {showHomeLink ? (
          <a className="ui-btn ui-btn-secondary" href="#/">
            Back to matches
          </a>
        ) : null}
      </div>
    </section>
  );
}
