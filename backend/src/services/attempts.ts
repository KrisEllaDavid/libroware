/**
 * Sign-in throttling, checked inside the login and signup resolvers.
 *
 * HTTP middleware cannot do this job: all it can go on is the operation name,
 * which is whatever the client chooses to send. The previous limiter only
 * applied to operations named "login", so naming a guess anything else (or
 * nothing) skipped it. Counting in the resolver sees every attempt.
 *
 * Counts live in memory, which suits the single API process of an install;
 * a restart clears them.
 */

import { GraphQLError } from "graphql";

const MAX_KEYS = 50_000;

/** Fixed-window counter per key. */
export class AttemptCounter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  /**
   * Counts an attempt before the work is done, so parallel requests cannot
   * all slip in under the limit, and says whether it may go ahead.
   */
  take(key: string, now = Date.now()): boolean {
    const hit = this.#hits.get(key);
    if (hit && hit.resetAt > now) {
      hit.count += 1;
      return hit.count <= this.limit;
    }
    if (this.#hits.size >= MAX_KEYS) this.#sweep(now);
    this.#hits.set(key, { count: 1, resetAt: now + this.windowMs });
    return true;
  }

  /** Gives back one attempt (a sign-in that succeeded should not use up the budget). */
  release(key: string): void {
    const hit = this.#hits.get(key);
    if (hit && hit.count > 0) hit.count -= 1;
  }

  /** Forgets a key entirely. */
  clear(key: string): void {
    this.#hits.delete(key);
  }

  #sweep(now: number): void {
    for (const [key, hit] of this.#hits) if (hit.resetAt <= now) this.#hits.delete(key);
  }
}

const FIFTEEN_MINUTES = 15 * 60_000;

/** Wrong passwords for one account from one address. Keyed with the address so
 *  guessing at a student's account cannot lock that student out everywhere. */
export const loginPerAccount = new AttemptCounter(20, FIFTEEN_MINUTES);

/** Wrong passwords from one address across all accounts (password spraying). */
export const loginPerAddress = new AttemptCounter(100, FIFTEEN_MINUTES);

/** Account creations from one address. */
export const signupPerAddress = new AttemptCounter(20, FIFTEEN_MINUTES);

/** Setup-code guesses from one address. The code has 32^8 values; ten tries a
 *  quarter of an hour keeps guessing it hopeless. */
export const setupPerAddress = new AttemptCounter(10, FIFTEEN_MINUTES);

export function tooManyAttempts(): GraphQLError {
  return new GraphQLError("Too many attempts, please try again later.", {
    extensions: { code: "TOO_MANY_REQUESTS" },
  });
}
