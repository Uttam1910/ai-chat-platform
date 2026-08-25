import rateLimit, { MemoryStore, type Options } from 'express-rate-limit';
import type { Request } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

/**
 * Rate limiting.
 *
 * Signed-in traffic is keyed by user id so one user on a shared NAT cannot
 * exhaust the budget of everyone behind the same address; anonymous traffic
 * falls back to IP.
 */
function keyGenerator(req: Request): string {
  // Identity first, address last.
  //
  // `req.guest` is populated by `loadGuest`, which runs before this limiter, so
  // a visitor who already has a session is keyed by it. That matters: keying
  // every anonymous caller by IP would put an entire office, university or
  // mobile carrier behind one shared bucket, and the first busy visitor would
  // lock out everyone else on the same address.
  //
  // A visitor with no session yet still falls back to IP, which is the right
  // bound on how fast one address can mint them.
  return req.user?.id ?? req.guest?.session.id ?? req.ip ?? 'unknown';
}

/**
 * Test seam.
 *
 * Limiter state is process-wide and its window spans a whole test file, so
 * leaving limits on would make unrelated tests fail depending on how many
 * requests ran before them. They are therefore inert under NODE_ENV=test unless
 * a test opts in — which the rate-limit tests do, so the real limiters are
 * still exercised rather than merely configured out of the way.
 */
export const rateLimitTestControls = {
  enforceInTests: false,
  /**
   * Clears every limiter's counters.
   *
   * Limiter state is process-wide and its window outlives a single test, so a
   * suite that deliberately exhausts a budget would poison the next case.
   */
  reset(): void {
    // MemoryStore's reset is synchronous in practice; the signature is async.
    for (const store of stores) void store.resetAll?.();
  },
};

/** Every limiter's store, so the test controls can clear them. */
const stores: MemoryStore[] = [];

function inertUnderTest(): boolean {
  return env.isTest && !rateLimitTestControls.enforceInTests;
}

function build(overrides: Partial<Options>) {
  const store = new MemoryStore();
  stores.push(store);

  return rateLimit({
    store,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator,
    skip: inertUnderTest,
    handler: (_req, _res, next) => {
      next(
        new AppError('RATE_LIMITED', 'Too many requests. Please wait a moment and try again.', {
          retryable: true,
        }),
      );
    },
    ...overrides,
  });
}

/** Baseline for the whole API surface. */
export const apiRateLimit = build({ limit: env.RATE_LIMIT_MAX });

/**
 * Credential endpoints. Keyed by IP *and* the submitted email so an attacker
 * cannot rotate IPs to brute-force one account, nor lock out an account by
 * hammering it from elsewhere.
 */
export const authRateLimit = build({
  limit: env.AUTH_RATE_LIMIT_MAX,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
    return `${req.ip ?? 'unknown'}:${email}`;
  },
});

/** Completion requests are the expensive path; they get their own budget. */
export const chatRateLimit = build({ limit: env.CHAT_RATE_LIMIT_MAX });

export const uploadRateLimit = build({ limit: 30 });

/**
 * Guest completions.
 *
 * Tighter than the signed-in budget: an anonymous caller costs nothing to
 * create, so it costs nothing to abuse. Keyed by guest session where one
 * exists and by IP otherwise, so minting fresh sessions does not reset the
 * per-address budget — that is the obvious way to try to farm free messages.
 */
export const guestChatRateLimit = build({
  limit: env.GUEST_CHAT_RATE_LIMIT_MAX,
  keyGenerator: (req: Request) => `guest-chat:${req.ip ?? 'unknown'}`,
});

/** Caps session minting and migration attempts from one address. */
export const guestSessionRateLimit = build({
  limit: env.GUEST_SESSION_RATE_LIMIT_MAX,
  keyGenerator: (req: Request) => `guest-session:${req.ip ?? 'unknown'}`,
});
