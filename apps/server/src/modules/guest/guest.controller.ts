import type { Request, Response } from 'express';
import { z } from 'zod';
import { sendData, sendNoContent } from '../../lib/http.js';
import { AppError } from '../../lib/errors.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import {
  clearGuestCookie,
  guestModeEnabled,
  quotaState,
  resolveGuestModel,
  revokeGuestSession,
} from './guest.service.js';
import { describePendingMigration, migrateGuestSession } from './guest.migration.js';

/**
 * Guest-specific endpoints.
 *
 * Deliberately small: chatting, listing conversations and reading messages all
 * go through the shared routes. Only the things that are *about* being a guest
 * live here — how much allowance is left, and claiming the session for an
 * account.
 */

export interface GuestStatusPayload {
  enabled: boolean;
  /** True once a session exists; false before the visitor's first message. */
  active: boolean;
  limit: number;
  used: number;
  remaining: number;
  exhausted: boolean;
  expiresAt: string | null;
  modelId: string | null;
  modelName: string | null;
  maxConversations: number;
}

/**
 * The guest's current standing.
 *
 * Intentionally does **not** create a session. A crawler or a preflight hitting
 * this endpoint should not leave a row behind; sessions are minted on the first
 * message. Before then the answer is simply "the full allowance is available".
 */
export async function status(req: Request, res: Response): Promise<void> {
  if (!guestModeEnabled()) {
    sendData(res, {
      enabled: false,
      active: false,
      limit: 0,
      used: 0,
      remaining: 0,
      exhausted: true,
      expiresAt: null,
      modelId: null,
      modelName: null,
      maxConversations: 0,
    } satisfies GuestStatusPayload);
    return;
  }

  // A signed-in user has no guest allowance to report.
  if (req.user) {
    const pending = req.guest ? await describePendingMigration(req.guest.session) : null;
    sendData(res, {
      enabled: true,
      active: false,
      limit: env.GUEST_MESSAGE_LIMIT,
      used: 0,
      remaining: env.GUEST_MESSAGE_LIMIT,
      exhausted: false,
      expiresAt: null,
      modelId: null,
      modelName: null,
      maxConversations: env.GUEST_MAX_CONVERSATIONS,
      pendingMigration: pending,
    });
    return;
  }

  let modelId: string | null = null;
  let modelName: string | null = null;
  try {
    const model = await resolveGuestModel();
    modelId = model.id;
    modelName = model.displayName;
  } catch {
    // No provider is configured. The composer surfaces that separately; the
    // allowance is still worth reporting.
  }

  if (!req.guest) {
    sendData(res, {
      enabled: true,
      active: false,
      limit: env.GUEST_MESSAGE_LIMIT,
      used: 0,
      remaining: env.GUEST_MESSAGE_LIMIT,
      exhausted: false,
      expiresAt: null,
      modelId,
      modelName,
      maxConversations: env.GUEST_MAX_CONVERSATIONS,
    } satisfies GuestStatusPayload);
    return;
  }

  const quota = quotaState(req.guest.session);
  sendData(res, {
    enabled: true,
    active: true,
    ...quota,
    expiresAt: req.guest.session.expiresAt.toISOString(),
    modelId,
    modelName,
    maxConversations: env.GUEST_MAX_CONVERSATIONS,
  } satisfies GuestStatusPayload);
}

export const migrateBody = z.object({
  /**
   * Explicit confirmation, required when an existing account signs in. Absent
   * or false is treated as "not confirmed" and refused, so a stray call can
   * never silently attach a stranger's conversation to an account.
   */
  confirm: z.boolean().default(false),
});

/**
 * Claims the held guest session for the signed-in account.
 *
 * Used by the sign-in flow, where migration is offered rather than assumed.
 * Registration migrates automatically — see auth.controller.
 */
export async function migrate(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new AppError('UNAUTHORIZED', 'Sign in to save this conversation.');

  const { confirm } = req.body as z.infer<typeof migrateBody>;
  if (!confirm) {
    throw AppError.badRequest('Confirmation is required to save a guest conversation.');
  }

  if (!req.guest) {
    // Nothing to claim — an already-migrated or expired cookie lands here.
    sendData(res, { migrated: false, alreadyMigrated: false, conversations: 0, messages: 0 });
    return;
  }

  const summary = await migrateGuestSession(req.guest.session.id, req.user.id);
  clearGuestCookie(res);

  logger.info({ userId: req.user.id, ...summary }, 'guest migration requested at sign-in');
  sendData(res, summary);
}

/** Ends the guest session and drops the cookie. Data is removed by cleanup. */
export async function end(req: Request, res: Response): Promise<void> {
  if (req.guest) await revokeGuestSession(req.guest.session.id);
  clearGuestCookie(res);
  sendNoContent(res);
}
