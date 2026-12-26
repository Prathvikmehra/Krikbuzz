/**
 * Compact CSS border spinner respecting prefers-reduced-motion via global animation rules.
 */
export function Spinner({ label }: { label?: string }) {
  return (
    <span
      className="spinner"
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
