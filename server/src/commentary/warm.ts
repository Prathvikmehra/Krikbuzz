/**
 * Tracks whether a match currently has active viewers so cold matches skip paid LLM calls.
 * A match is warm if >=1 live WebSocket is connected or a read endpoint was hit recently.
 */
export class WarmMatchTracker {
  private readonly lastHttpReadMs = new Map<string, number>();
  private readonly wsCounts = new Map<string, number>();

  constructor(
    private readonly warmSeconds = 120,
    private readonly now: () => number = Date.now
  ) {}

  markHttpRead(matchId: string): void {
    this.lastHttpReadMs.set(matchId, this.now());
  }

  setRoomCount(matchId: string, count: number): void {
    if (count <= 0) {
      this.wsCounts.delete(matchId);
    } else {
      this.wsCounts.set(matchId, count);
    }
  }

  isWarm(matchId: string): boolean {
    if ((this.wsCounts.get(matchId) ?? 0) > 0) {
      return true;
    }
    const lastRead = this.lastHttpReadMs.get(matchId);
    if (lastRead === undefined) {
      return false;
    }
    return this.now() - lastRead <= this.warmSeconds * 1000;
  }
}
