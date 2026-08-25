import rateLimit, { type Options } from 'express-rate-limit';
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
  return req.user?.id ?? req.ip ?? 'unknown';
}

function build(overrides: Partial<Options>) {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator,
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
