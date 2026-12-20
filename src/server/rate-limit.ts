export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

const MAX_KEYS = 10_000;

/** Counts requests per key in fixed windows, in memory only. */
export class RateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  #windowStart = 0;
  #counts = new Map<string, number>();

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  /** Requests that are left in the current window. */
  remaining(key: string): number {
    const over = this.#now() - this.#windowStart >= this.#windowMs;
    return over ? this.#limit : Math.max(0, this.#limit - (this.#counts.get(key) ?? 0));
  }

  allow(key: string): boolean {
    const now = this.#now();
    if (now - this.#windowStart >= this.#windowMs || this.#counts.size > MAX_KEYS) {
      this.#windowStart = now;
      this.#counts = new Map();
    }
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    return count <= this.#limit;
  }

  /** Takes back one allowed request that had no consequences. */
  giveBack(key: string): void {
    this.#counts.set(key, Math.max(0, (this.#counts.get(key) ?? 0) - 1));
  }
}
