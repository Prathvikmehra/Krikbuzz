/**
 * Pure digit-slot decomposition and vertical percentage offset helpers for RollingNumber columns.
 */
export type RollingToken =
  | { kind: 'digit'; digit: number; offsetPct: number; key: string }
  | { kind: 'sep'; char: string; key: string };

export function digitTranslatePct(digit: number): number {
  const clamped = Math.max(0, Math.min(9, Math.trunc(digit)));
  return -(clamped * 10);
}

export function buildRollingTokens(value: string): RollingToken[] {
  const tokens: RollingToken[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch >= '0' && ch <= '9') {
      const digit = Number(ch);
      tokens.push({
        kind: 'digit',
        digit,
        offsetPct: digitTranslatePct(digit),
        key: `d-${value.length - i}`
      });
    } else {
      tokens.push({
        kind: 'sep',
        char: ch,
        key: `s-${i}-${ch}`
      });
    }
  }
  return tokens;
}
