import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { generateToken, timingSafeEqualString } from '../lib/crypto.js';

/**
 * Double-submit CSRF protection.
 *
 * Session cookies are SameSite=Lax, which already blocks cross-site form posts,
 * but Lax is a browser behaviour rather than a server guarantee. The server
 * additionally requires a header echoing a non-HttpOnly cookie value: a
 * cross-origin page can cause the cookie to be *sent* but cannot *read* it, so
 * it cannot produce the matching header.
 */

export const CSRF_COOKIE = 'atlas_csrf';
export const CSRF_HEADER = 'x-csrf-token';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Ensures every client holds a CSRF token, including before sign-in. */
export function issueCsrfToken(req: Request, res: Response, next: NextFunction): void {
  if (!req.cookies?.[CSRF_COOKIE]) {
    const token = generateToken(24);
    res.cookie(CSRF_COOKIE, token, {
      httpOnly: false, // deliberately readable — the client must echo it back
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAMESITE,
      path: '/',
      maxAge: env.sessionTtlMs,
    });
    // Make it visible to handlers within this same request.
    req.cookies = { ...req.cookies, [CSRF_COOKIE]: token };
  }
  next();
}

export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.get(CSRF_HEADER);

  if (!cookieToken || !headerToken || !timingSafeEqualString(cookieToken, headerToken)) {
    next(
      new AppError('FORBIDDEN', 'Your session could not be verified. Please refresh and try again.'),
    );
    return;
  }

  next();
}
