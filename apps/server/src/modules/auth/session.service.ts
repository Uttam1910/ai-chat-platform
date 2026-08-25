import type { Request, Response } from 'express';
import type { Session, User } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { generateToken, hashToken } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';

/**
 * Server-side sessions.
 *
 * The cookie holds an opaque random token; the database holds only its SHA-256
 * hash. That makes sessions individually revocable (unlike a stateless JWT) and
 * means a leaked database dump cannot be replayed as live sessions.
 */

export const SESSION_COOKIE = 'atlas_session';

/** `lastUsedAt` is refreshed at most this often, to avoid a write per request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export interface AuthenticatedSession {
  session: Session;
  user: User;
}

export async function createSession(userId: string, req: Request): Promise<string> {
  const token = generateToken(32);

  await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
      ipAddress: req.ip ?? null,
      expiresAt: new Date(Date.now() + env.sessionTtlMs),
    },
  });

  return token;
}

export async function resolveSession(token: string): Promise<AuthenticatedSession | null> {
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!session) return null;
  if (session.revokedAt) return null;
  if (session.expiresAt.getTime() <= Date.now()) return null;
  if (session.user.status !== 'ACTIVE') return null;

  if (Date.now() - session.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    // Fire-and-forget: a failed touch must not fail the request.
    prisma.session
      .update({ where: { id: session.id }, data: { lastUsedAt: new Date() } })
      .catch((error) => logger.debug({ err: error }, 'session touch failed'));
  }

  const { user, ...rest } = session;
  return { session: rest as Session, user };
}

export async function revokeSession(sessionId: string): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<number> {
  const result = await prisma.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: '/',
    maxAge: env.sessionTtlMs,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: '/',
  });
}

/** Housekeeping: drop rows that can no longer authenticate anyone. */
export async function pruneExpiredSessions(): Promise<number> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const result = await prisma.session.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: new Date() } }, { revokedAt: { lt: cutoff } }],
    },
  });
  if (result.count > 0) logger.debug({ removed: result.count }, 'pruned expired sessions');
  return result.count;
}

/** Active sessions for the account settings screen. */
export async function listSessions(userId: string): Promise<Session[]> {
  return prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
    take: 20,
  });
}
