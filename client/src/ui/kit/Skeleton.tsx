/**
 * Accessible loading skeleton card whose shimmer animation halts cleanly under prefers-reduced-motion.
 */
export function Skeleton({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="card skeleton-card" role="status" aria-busy="true" aria-label={label}>
      <div className="skeleton-line" style={{ width: '42%' }} />
      <div className="skeleton-line skeleton-line-lg" style={{ width: '78%' }} />
      <div className="skeleton-line" style={{ width: '58%' }} />
    </div>
  );
}
