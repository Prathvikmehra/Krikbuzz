/**
 * Plain empty-state card used when no matches exist or a live match has no deliveries yet.
 * Keeps copy clear and concise without placeholder clutter.
 */
interface EmptyStateProps {
  message: string;
}

export function EmptyState({ message }: EmptyStateProps) {
  return (
    <div className="card">
      <p className="muted" style={{ margin: 0 }}>
        {message}
      </p>
    </div>
  );
}
