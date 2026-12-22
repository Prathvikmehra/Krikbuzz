/**
 * Loading skeleton card shown while initial match list or match state is fetching.
 * Uses aria-busy and plain structural placeholders.
 */
export function Skeleton({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="card" aria-busy="true" aria-label={label}>
      <div className="skeleton-line" style={{ width: '45%' }} />
      <div className="skeleton-line" style={{ width: '75%', height: '1.5rem' }} />
      <div className="skeleton-line" style={{ width: '60%' }} />
    </div>
  );
}
