/**
 * Pure client-side countdown formatter for upcoming cricket fixtures.
 * Formats remaining time into glanceable labels ("Starts in 1d 3h", "Starts in 45m").
 */
export function formatCountdown(startsAt: string | null, nowMs: number = Date.now()): string | null {
  if (!startsAt) return null;
  const targetMs = Date.parse(startsAt);
  if (Number.isNaN(targetMs)) return null;

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return 'Starting soon';

  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return 'Starts in <1m';

  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;

  if (days >= 1) {
    return hours > 0 ? `Starts in ${days}d ${hours}h` : `Starts in ${days}d`;
  }
  if (totalHours >= 1) {
    return minutes > 0 ? `Starts in ${totalHours}h ${minutes}m` : `Starts in ${totalHours}h`;
  }
  return `Starts in ${totalMinutes}m`;
}
