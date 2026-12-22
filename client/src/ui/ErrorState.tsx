/**
 * Reusable error card with a 44px+ Retry button and optional Home link.
 * Used for network failures, timeouts, and 404 match-not-found views.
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
    <section className="card" role="alert">
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      <p className="muted">{message}</p>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        {onRetry ? (
          <button type="button" className="btn" onClick={onRetry}>
            Retry
          </button>
        ) : null}
        {showHomeLink ? (
          <a className="btn btn-secondary" href="#/">
            Back to matches
          </a>
        ) : null}
      </div>
    </section>
  );
}
