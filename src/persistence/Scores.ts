import type { ScoreStore } from "../challenges/ChallengeSystem";

const PREFIX = "momentum.best.";

/** Best results, kept in the browser. Without storage they last as long as the page does. */
export class BrowserScores implements ScoreStore {
  private readonly session = new Map<string, number>();

  read(key: string): number | null {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (raw !== null) return Number(raw); // the reader rejects anything that is not a sensible score
    } catch {
      /* storage unavailable */
    }
    return this.session.get(key) ?? null;
  }

  write(key: string, value: number): void {
    this.session.set(key, value);
    try {
      localStorage.setItem(PREFIX + key, String(value));
    } catch {
      /* storage unavailable: kept for this session */
    }
  }
}
