import type { Request, Response } from 'express';
import type { GuestSession, Prisma, User } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { generateToken, hashToken } from '../../lib/crypto.js';
import { getDefaultModel, resolveModel } from '../../ai/services/model-catalog.service.js';
import type { ModelDescriptor } from '../../ai/types/index.js';

/**
 * Anonymous visitor sessions.
 *
 * The shape mirrors `session.service.ts` on purpose: an opaque high-entropy
 * token in an HttpOnly cookie, with only its SHA-256 hash persisted. Nothing
 * about the identity is client-supplied or client-readable, so a guest id
 * cannot be forged, guessed from another guest's id, or edited in devtools.
 *
 * Each session owns a shadow `User` row with `kind = GUEST`. That is what makes
 * the rest of the application work unchanged: conversations, messages, usage
 * records, the ownership gate and the run registry all key off a user id and
 * neither know nor care that this one is temporary. The alternative — a second,
 * parallel ownership system — is precisely where cross-tenant bugs live.
 *
 * A guest is still never an authenticated principal: `req.user` is not set for
 * them, so `requireAuth` continues to reject them on every account-only route.
 */

export const GUEST_COOKIE = 'atlas_guest';

/** `lastSeenAt` is refreshed at most this often, to avoid a write per request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export interface ResolvedGuest {
  session: GuestSession;
  /** The shadow user that owns this guest's conversations. */
  user: User;
}

export interface GuestQuotaState {
  limit: number;
  used: number;
  remaining: number;
  exhausted: boolean;
}

export function guestModeEnabled(): boolean {
  return env.GUEST_MODE_ENABLED;
}

function assertGuestModeEnabled(): void {
  if (!env.GUEST_MODE_ENABLED) {
    throw new AppError('GUEST_MODE_DISABLED', 'Guest access is not available. Please sign in.');
  }
}

export function quotaState(session: Pick<GuestSession, 'messageCount'>): GuestQuotaState {
  const limit = env.GUEST_MESSAGE_LIMIT;
  const used = Math.min(session.messageCount, limit);
  return { limit, used, remaining: Math.max(0, limit - used), exhausted: used >= limit };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Creates a guest session and its shadow user in one transaction.
 *
 * Both rows or neither: a session pointing at a missing user would authenticate
 * a caller who then owns nothing, and a shadow user without a session would be
 * unreachable garbage.
 */
export async function createGuestSession(req: Request): Promise<{ token: string; guest: ResolvedGuest }> {
  assertGuestModeEnabled();

  const token = generateToken(32);

  const guest = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        // A guest has no email and no password — enforced by a CHECK constraint
        // as well as by this code, so no guest row can ever become sign-in-able.
        email: null,
        passwordHash: null,
        kind: 'GUEST',
        name: 'Guest',
        avatarColor: 'slate',
      },
    });

    const session = await tx.guestSession.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + env.guestSessionTtlMs),
        userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
        ipAddress: req.ip ?? null,
      },
    });

    return { session, user };
  });

  logger.info({ guestSessionId: guest.session.id }, 'guest session created');
  return { token, guest };
}

/**
 * Resolves a guest cookie to its session.
 *
 * Returns null — never throws — for anything unusable, so a stale or forged
 * cookie simply means "not a guest" rather than an error the caller must handle.
 */
export async function resolveGuestSession(token: string): Promise<ResolvedGuest | null> {
  if (!env.GUEST_MODE_ENABLED) return null;

  const session = await prisma.guestSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!session) return null;
  if (session.revokedAt) return null;
  // A migrated session is spent: its data now belongs to a real account, and
  // reusing the cookie must not resurrect a second anonymous identity.
  if (session.migratedAt) return null;
  if (session.expiresAt.getTime() <= Date.now()) return null;
  if (!session.user || session.user.kind !== 'GUEST') return null;
  if (session.user.status !== 'ACTIVE') return null;

  if (Date.now() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    // Fire-and-forget: a failed touch must not fail the request.
    prisma.guestSession
      .update({ where: { id: session.id }, data: { lastSeenAt: new Date() } })
      .catch((error) => logger.debug({ err: error }, 'guest session touch failed'));
  }

  const { user, ...rest } = session;
  return { session: rest as GuestSession, user };
}

export function setGuestCookie(res: Response, token: string): void {
  res.cookie(GUEST_COOKIE, token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: '/',
    maxAge: env.guestSessionTtlMs,
  });
}

export function clearGuestCookie(res: Response): void {
  res.clearCookie(GUEST_COOKIE, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: '/',
  });
}

/** Ends a guest session without destroying its data (cleanup handles that). */
export async function revokeGuestSession(sessionId: string): Promise<void> {
  await prisma.guestSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------

/**
 * Consumes one message from the guest's allowance.
 *
 * A single conditional UPDATE does the check and the increment together, so it
 * is race-free by construction: two tabs submitting simultaneously cannot both
 * read `messageCount = 9` and both proceed. Whichever statement runs second
 * matches zero rows and is refused. No advisory lock, no read-then-write.
 */
export async function consumeGuestMessage(sessionId: string): Promise<GuestQuotaState> {
  const limit = env.GUEST_MESSAGE_LIMIT;

  const rows = await prisma.$queryRaw<{ message_count: number }[]>`
    UPDATE guest_sessions
       SET message_count = message_count + 1,
           last_seen_at  = now(),
           updated_at    = now()
     WHERE id = ${sessionId}::uuid
       AND revoked_at IS NULL
       AND migrated_at IS NULL
       AND expires_at > now()
       AND message_count < ${limit}
     RETURNING message_count
  `;

  if (rows.length === 0) {
    // Distinguish "used it all" from "the session is no longer usable" — the
    // client shows a conversion dialog for one and starts fresh for the other.
    const session = await prisma.guestSession.findUnique({ where: { id: sessionId } });
    if (!session || session.revokedAt || session.migratedAt || session.expiresAt.getTime() <= Date.now()) {
      throw new AppError('GUEST_SESSION_EXPIRED', 'Your guest session has ended. Reload to start again.');
    }
    throw new AppError(
      'GUEST_LIMIT_REACHED',
      `You have used all ${limit} free messages. Create a free account to keep going.`,
      { details: quotaState(session) },
    );
  }

  return quotaState({ messageCount: rows[0].message_count });
}

/**
 * Returns one message to the allowance.
 *
 * Called when a request was accepted but produced nothing — the provider was
 * unreachable, rejected the request, or failed before emitting a single token.
 * Charging for an answer that never arrived would be plainly unfair, and the
 * visitor has no support channel to appeal it.
 *
 * Never drops below zero, and never resurrects a spent session.
 */
export async function refundGuestMessage(sessionId: string, reason: string): Promise<void> {
  try {
    const updated = await prisma.$executeRaw`
      UPDATE guest_sessions
         SET message_count = GREATEST(message_count - 1, 0),
             updated_at    = now()
       WHERE id = ${sessionId}::uuid
         AND migrated_at IS NULL
         AND message_count > 0
    `;
    if (updated > 0) {
      logger.info({ guestSessionId: sessionId, reason }, 'guest message refunded');
    }
  } catch (error) {
    // Accounting must never turn a failed answer into a failed request.
    logger.warn({ err: error, guestSessionId: sessionId }, 'guest refund failed');
  }
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

/**
 * The model a guest gets.
 *
 * A guest never chooses: any `modelId` in the request body is ignored. Letting
 * an anonymous caller select the most expensive model on the menu is an obvious
 * way to burn budget, and the selector is hidden for guests anyway. Operators
 * pin the choice with `GUEST_MODEL_ID`; otherwise it is the server default.
 */
export async function resolveGuestModel(): Promise<ModelDescriptor> {
  if (env.GUEST_MODEL_ID) {
    try {
      return await resolveModel(env.GUEST_MODEL_ID);
    } catch (error) {
      logger.warn(
        { err: error, modelId: env.GUEST_MODEL_ID },
        'configured GUEST_MODEL_ID is unavailable; falling back to the default model',
      );
    }
  }
  return getDefaultModel();
}

/** Caps how many temporary conversations one visitor can accumulate. */
export async function assertGuestCanCreateConversation(userId: string): Promise<void> {
  const count = await prisma.conversation.count({ where: { userId, deletedAt: null } });
  if (count >= env.GUEST_MAX_CONVERSATIONS) {
    throw new AppError(
      'GUEST_LIMIT_REACHED',
      `Guests can keep ${env.GUEST_MAX_CONVERSATIONS} conversations at a time. Create a free account for unlimited history.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

/**
 * Removes guest data that is past its retention window.
 *
 * Deleting the shadow user cascades to its conversations, messages, parts,
 * attachments and usage records, so one delete disposes of everything a guest
 * left behind. Live sessions are never touched: the predicate requires the
 * session to be expired, revoked or migrated *and* past the retention window on
 * top of that.
 *
 * Runs on an interval in-process today (see server.ts). It is written as a
 * plain function with no request context so it can be lifted into a worker or a
 * cron job unchanged.
 */
export async function pruneGuestSessions(now = new Date()): Promise<{ sessions: number; users: number }> {
  const cutoff = new Date(now.getTime() - env.guestRetentionMs);

  const expired = await prisma.guestSession.findMany({
    where: {
      OR: [
        { expiresAt: { lt: cutoff } },
        { revokedAt: { lt: cutoff } },
        { migratedAt: { lt: cutoff } },
      ],
    },
    select: { id: true, userId: true },
    take: 500,
  });

  if (expired.length === 0) return { sessions: 0, users: 0 };

  const userIds = expired.map((session) => session.userId).filter((id): id is string => id !== null);

  const [users, sessions] = await prisma.$transaction([
    // Guarded on `kind` so a bug that mis-set `userId` could never delete a
    // real account along with its conversations.
    prisma.user.deleteMany({ where: { id: { in: userIds }, kind: 'GUEST' } }),
    prisma.guestSession.deleteMany({ where: { id: { in: expired.map((s) => s.id) } } }),
  ]);

  logger.info({ sessions: sessions.count, users: users.count }, 'pruned guest sessions');
  return { sessions: sessions.count, users: users.count };
}

export type { GuestSession, Prisma };
