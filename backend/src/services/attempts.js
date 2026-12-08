/**
 * Sign-in throttling, checked inside the login and signup resolvers.
 *
 * HTTP middleware cannot do this job: all it can go on is the operation name,
 * which is whatever the client chooses to send. The previous limiter only
 * applied to operations named "login", so naming a guess anything else (or
 * nothing) skipped it. Counting in the resolver sees every attempt.
 *
 * Counts live in memory, which suits a single API process; a restart clears them.
 */

const { GraphQLError } = require("graphql");

const MAX_KEYS = 50000;
const FIFTEEN_MINUTES = 15 * 60 * 1000;

/** Fixed-window counter per key. */
class AttemptCounter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  /**
   * Counts an attempt before the work is done, so parallel requests cannot
   * all slip in under the limit, and says whether it may go ahead.
   */
  take(key, now = Date.now()) {
    const hit = this.hits.get(key);
    if (hit && hit.resetAt > now) {
      hit.count += 1;
      return hit.count <= this.limit;
    }
    if (this.hits.size >= MAX_KEYS) {
      for (const [k, h] of this.hits) if (h.resetAt <= now) this.hits.delete(k);
    }
    this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
    return true;
  }

  /** Gives back one attempt (a sign-in that succeeded should not use up the budget). */
  release(key) {
    const hit = this.hits.get(key);
    if (hit && hit.count > 0) hit.count -= 1;
  }

  clear(key) {
    this.hits.delete(key);
  }
}

module.exports = {
  // Wrong passwords for one account from one address. Keyed with the address so
  // guessing at a student's account cannot lock that student out everywhere.
  loginPerAccount: new AttemptCounter(20, FIFTEEN_MINUTES),
  // Wrong passwords from one address across all accounts (password spraying).
  loginPerAddress: new AttemptCounter(100, FIFTEEN_MINUTES),
  // Account creations from one address.
  signupPerAddress: new AttemptCounter(20, FIFTEEN_MINUTES),

  tooManyAttempts: () =>
    new GraphQLError("Too many attempts, please try again later.", {
      extensions: { code: "TOO_MANY_REQUESTS" },
    }),
};
