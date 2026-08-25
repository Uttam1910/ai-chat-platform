import type { GuestSession } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';

/**
 * Claiming a guest's work for a real account.
 *
 * The conversation a visitor was in the middle of is the whole reason they
 * signed up. Losing it at the moment of conversion would be the worst possible
 * time to lose it, so this runs in one transaction and is safe to call twice.
 *
 * Nothing is copied. The guest's rows are *reassigned* — same conversation ids,
 * same message ids, same sequences, same timestamps, same parts. Copying would
 * risk drift and duplication; reassignment cannot, and it means a URL the
 * visitor had open still resolves after they register.
 */

export interface MigrationSummary {
  /** True when this call performed the migration. */
  migrated: boolean;
  /** True when a previous call already did it — not an error. */
  alreadyMigrated: boolean;
  conversations: number;
  messages: number;
  attachments: number;
}

const NOTHING: MigrationSummary = {
  migrated: false,
  alreadyMigrated: false,
  conversations: 0,
  messages: 0,
  attachments: 0,
};

/** What a signed-in user would gain by claiming the guest session they hold. */
export async function describePendingMigration(
  session: GuestSession,
): Promise<{ conversations: number; messages: number } | null> {
  if (session.migratedAt || !session.userId) return null;

  const [conversations, messages] = await Promise.all([
    prisma.conversation.count({ where: { userId: session.userId, deletedAt: null } }),
    prisma.message.count({ where: { conversation: { userId: session.userId, deletedAt: null } } }),
  ]);

  if (conversations === 0) return null;
  return { conversations, messages };
}

/**
 * Reassigns everything a guest session owns to `targetUserId`.
 *
 * Idempotency comes from `migratedAt`, read back inside the transaction under a
 * row lock. Two concurrent calls — a double-submitted registration, or a
 * refresh mid-request — serialise on that lock; the second sees the marker and
 * returns `alreadyMigrated` without touching a row.
 */
export async function migrateGuestSession(
  guestSessionId: string,
  targetUserId: string,
): Promise<MigrationSummary> {
  const target = await prisma.user.findFirst({
    where: { id: targetUserId, kind: 'REGISTERED', status: 'ACTIVE' },
    select: { id: true },
  });
  if (!target) {
    // Migrating into a guest — or into nothing — would be a no-op at best and a
    // data leak at worst.
    throw AppError.badRequest('Guest data can only be claimed by an active account.');
  }

  return prisma.$transaction(async (tx) => {
    // Serialise concurrent claims of this session before reading its state.
    const locked = await tx.$queryRaw<{ id: string; user_id: string | null; migrated_at: Date | null }[]>`
      SELECT id, user_id, migrated_at
        FROM guest_sessions
       WHERE id = ${guestSessionId}::uuid
         FOR UPDATE
    `;

    const session = locked[0];
    if (!session) return { ...NOTHING };
    if (session.migrated_at) return { ...NOTHING, alreadyMigrated: true };
    if (!session.user_id) return { ...NOTHING, alreadyMigrated: true };

    const guestUserId = session.user_id;

    // Guard: never reassign rows off a real account. If `userId` ever pointed
    // somewhere it should not, this stops the damage rather than causing it.
    const guestUser = await tx.user.findFirst({
      where: { id: guestUserId, kind: 'GUEST' },
      select: { id: true },
    });
    if (!guestUser) {
      throw AppError.internal('Guest session is not linked to a guest account.');
    }

    const messages = await tx.message.count({
      where: { conversation: { userId: guestUserId } },
    });

    // Reassign every row that hangs off the guest user. Ordering does not
    // matter inside the transaction, but the set must be exhaustive — anything
    // missed here is deleted when the shadow user goes.
    const conversations = await tx.conversation.updateMany({
      where: { userId: guestUserId },
      data: { userId: targetUserId },
    });
    const attachments = await tx.attachment.updateMany({
      where: { userId: guestUserId },
      data: { userId: targetUserId },
    });
    await tx.usageRecord.updateMany({
      where: { userId: guestUserId },
      data: { userId: targetUserId },
    });
    // Guests never open the settings screen, but an upsert elsewhere could have
    // created a row; it must not survive as a duplicate for the real account.
    await tx.userSettings.deleteMany({ where: { userId: guestUserId } });

    // Mark spent *before* the shadow user is removed, so the `SET NULL` on
    // `guest_sessions.user_id` cannot be mistaken for "never linked".
    await tx.guestSession.update({
      where: { id: guestSessionId },
      data: {
        migratedAt: new Date(),
        migratedToUser: targetUserId,
        revokedAt: new Date(),
      },
    });

    // Nothing references it any more, so this cascades to nothing. If the list
    // above were ever incomplete, the integration tests would catch it here:
    // the orphaned rows would vanish and the counts would not add up.
    await tx.user.delete({ where: { id: guestUserId } });

    logger.info(
      {
        guestSessionId,
        targetUserId,
        conversations: conversations.count,
        messages,
      },
      'guest session migrated',
    );

    return {
      migrated: true,
      alreadyMigrated: false,
      conversations: conversations.count,
      messages,
      attachments: attachments.count,
    };
  });
}
