import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../lib/errors.js';
import { SESSION_COOKIE, clearSessionCookie, resolveSession } from '../modules/auth/session.service.js';

/**
 * Attaches the caller's identity when a valid session cookie is present.
 *
 * Never rejects — it is safe on public routes and lets rate limiting key by
 * user id even on endpoints that do not require authentication.
 */
export async function loadSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token || typeof token !== 'string') {
    next();
    return;
  }

  try {
    const resolved = await resolveSession(token);
    if (resolved) {
      req.user = resolved.user;
      req.session = resolved.session;
    } else {
      // The cookie is stale; clearing it stops the browser resending it forever.
      clearSessionCookie(res);
    }
    next();
  } catch (error) {
    next(error);
  }
}

/** Gate for every protected route. Ownership checks happen in the services. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError('UNAUTHORIZED', 'You need to sign in to continue.'));
    return;
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError('UNAUTHORIZED', 'You need to sign in to continue.'));
    return;
  }
  if (req.user.role !== 'ADMIN') {
    next(new AppError('FORBIDDEN', 'This area is restricted to administrators.'));
    return;
  }
  next();
}

/** Narrowing helper for handlers that run behind `requireAuth`. */
export function currentUser(req: Request) {
  if (!req.user) throw new AppError('UNAUTHORIZED', 'You need to sign in to continue.');
  return req.user;
}
