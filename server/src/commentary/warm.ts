/**
 * Tracks whether a match currently has active viewers so cold matches skip paid LLM calls.
 * Defines the shared WarmTracker contract implemented locally and over Redis via SharedWarmMatchTracker.
 */
export interface WarmTracker {
  markHttpRead(matchId: string): void;
  setRoomCount(matchId: string, count: number): void;
  isWarm(matchId: string): boolean | Promise<boolean>;
}

export class WarmMatchTracker implements WarmTracker {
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
