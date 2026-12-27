/**
 * Masks user email addresses for admin read views so full addresses are never exposed in responses.
 * Preserves only the first character of the local part plus the domain (e.g. "p***@gmail.com").
 */
export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) {
    return '***';
  }
  const firstChar = trimmed[0];
  const domain = trimmed.slice(atIdx + 1);
  return `${firstChar}***@${domain}`;
}
