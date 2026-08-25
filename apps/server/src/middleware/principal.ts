import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../lib/errors.js';
import {
  GUEST_COOKIE,
  clearGuestCookie,
  createGuestSession,
  guestModeEnabled,
  resolveGuestSession,
  setGuestCookie,
  type ResolvedGuest,
} from '../modules/guest/guest.service.js';

/**
 * Principals.
 *
 * A *principal* is whoever owns the data a request is about. There are two
 * kinds, and the distinction is deliberate:
 *
 *   - `user`  — an authenticated account holder. `req.user` is set.
 *   - `guest` — an anonymous visitor. `req.user` is **never** set.
 *
 * Because `req.user` stays empty for guests, `requireAuth` keeps rejecting them
 * on every account-only route without a single change to those routes. Guest
 * access is therefore an *addition* to the authorization model, not a hole in
 * it: routes opt in by using `requirePrincipal`, and everything else stays shut.
 *
 * Both kinds carry a `userId`, because a guest owns a shadow user row. That is
 * what lets conversations, messages, usage and the run registry work unchanged —
 * one ownership gate, exercised by both kinds of caller.
 */

export type PrincipalKind = 'user' | 'guest';

export interface Principal {
  kind: PrincipalKind;
  /** The row that owns this caller's conversations. */
  userId: string;
  /** Present only for guests. */
  guestSessionId?: string;
  isGuest: boolean;
}

/**
 * Attaches the guest session when one is present and the caller is not signed in.
 *
 * An authenticated user always wins: if someone signs in while holding a guest
 * cookie, they act as themselves. The guest cookie is left alone rather than
 * cleared, because it is still needed to offer them their guest conversation.
 */
export async function loadGuest(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.user) {
    // Still resolve it, so the login/migration flow can see what is on offer —
    // but it is never used as an identity while a real user is present.
    const token = req.cookies?.[GUEST_COOKIE];
    if (typeof token === 'string' && token && guestModeEnabled()) {
      try {
        req.guest = (await resolveGuestSession(token)) ?? undefined;
      } catch {
        // A guest lookup must never break an authenticated request.
      }
    }
    next();
    return;
  }

  const token = req.cookies?.[GUEST_COOKIE];
  if (typeof token !== 'string' || !token) {
    next();
    return;
  }

  try {
    const guest = await resolveGuestSession(token);
    if (guest) {
      req.guest = guest;
    } else {
      // Stale, revoked, expired or already migrated: stop the browser resending
      // it forever, and let the caller start a fresh session if they chat again.
      clearGuestCookie(res);
    }
    next();
  } catch (error) {
    next(error);
  }
}

/** Builds the principal for a request, or null when it is anonymous. */
export function principalOf(req: Request): Principal | null {
  if (req.user) {
    return { kind: 'user', userId: req.user.id, isGuest: false };
  }
  if (req.guest) {
    return {
      kind: 'guest',
      userId: req.guest.user.id,
      guestSessionId: req.guest.session.id,
      isGuest: true,
    };
  }
  return null;
}

/**
 * Gate for routes that serve both signed-in users and guests.
 *
 * Rejects only when neither identity is present. Note what it does *not* do: it
 * never mints a guest session. Sessions are created on the first message, so a
 * crawler hitting a GET does not leave a row behind.
 */
export function requirePrincipal(req: Request, _res: Response, next: NextFunction): void {
  const principal = principalOf(req);
  if (!principal) {
    next(new AppError('UNAUTHORIZED', 'You need to sign in to continue.'));
    return;
  }
  req.principal = principal;
  next();
}

/**
 * Gate for reads of one resource by id.
 *
 * An anonymous caller gets 404, not 401. From their position the resource
 * genuinely cannot be found — they own nothing — and it matches the policy used
 * everywhere else: something you may not see is reported as absent rather than
 * forbidden, so the response never confirms that an id exists.
 *
 * It also produces the right screen. Someone who opens a shared link, or comes
 * back after their guest session expired, sees "conversation not found" instead
 * of being bounced to a sign-in wall for something that was never theirs.
 */
export function requirePrincipalOrNotFound(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const principal = principalOf(req);
  if (!principal) {
    next(new AppError('NOT_FOUND', 'That conversation could not be found.'));
    return;
  }
  req.principal = principal;
  next();
}

/**
 * Same as `requirePrincipal`, but tolerates an anonymous caller.
 *
 * For endpoints that describe the world rather than return someone's data — the
 * model catalogue, guest status — where the answer differs by principal but an
 * anonymous caller still deserves one.
 */
export function loadPrincipal(req: Request, _res: Response, next: NextFunction): void {
  const principal = principalOf(req);
  if (principal) req.principal = principal;
  next();
}

/**
 * Like `requirePrincipal`, but mints a guest session for an anonymous caller.
 *
 * Used only on the endpoints where a visitor is doing something — sending a
 * message, starting a conversation. Session creation is deliberately confined
 * to those: a GET should never leave a row behind, so crawlers, preflights and
 * link previews cost nothing.
 *
 * The cookie is set here, before any handler runs, which matters for the
 * streaming routes: headers are flushed the moment the SSE response opens, and
 * a Set-Cookie after that point would be lost.
 */
export async function ensureGuestPrincipal(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const existing = principalOf(req);
  if (existing) {
    req.principal = existing;
    next();
    return;
  }

  if (!guestModeEnabled()) {
    next(new AppError('UNAUTHORIZED', 'You need to sign in to continue.'));
    return;
  }

  try {
    const { token, guest } = await createGuestSession(req);
    setGuestCookie(res, token);
    req.guest = guest;
    req.principal = {
      kind: 'guest',
      userId: guest.user.id,
      guestSessionId: guest.session.id,
      isGuest: true,
    };
    next();
  } catch (error) {
    next(error);
  }
}

/** Narrowing helper for handlers behind `requirePrincipal`. */
export function currentPrincipal(req: Request): Principal {
  if (!req.principal) {
    throw new AppError('UNAUTHORIZED', 'You need to sign in to continue.');
  }
  return req.principal;
}

/** Refuses a capability that only account holders get. */
export function assertNotGuest(principal: Principal, capability: string): void {
  if (principal.isGuest) {
    throw new AppError('GUEST_LIMIT_REACHED', `Create a free account to ${capability}.`);
  }
}

export type { ResolvedGuest };
