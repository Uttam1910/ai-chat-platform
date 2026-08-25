import type { Request, Response } from 'express';
import { sendData, sendNoContent } from '../../lib/http.js';
import { currentUser } from '../../middleware/auth.js';
import * as authService from './auth.service.js';
import * as sessionService from './session.service.js';
import { clearGuestCookie } from '../guest/guest.service.js';
import { describePendingMigration, migrateGuestSession } from '../guest/guest.migration.js';
import { logger } from '../../lib/logger.js';
import type {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  updateProfileSchema,
} from './auth.schemas.js';
import type { z } from 'zod';

export async function register(req: Request, res: Response): Promise<void> {
  const input = req.body as z.infer<typeof registerSchema>;
  const { user, sessionToken } = await authService.register(input, req);
  sessionService.setSessionCookie(res, sessionToken);

  // Registration migrates automatically. The conversation the visitor was in
  // the middle of is *why* they just created an account — asking them to
  // confirm keeping it would be asking a question with one sensible answer,
  // and losing it here would be the worst possible moment to lose it.
  //
  // This is unambiguous in a way that sign-in is not: the account did not
  // exist a moment ago, so the guest data cannot belong to anyone else.
  let migration = null;
  if (req.guest) {
    try {
      migration = await migrateGuestSession(req.guest.session.id, user.id);
      clearGuestCookie(res);
      logger.info({ userId: user.id, ...migration }, 'guest conversation migrated on registration');
    } catch (error) {
      // A failed migration must not fail the registration — the account is
      // already created and the visitor is signed in. The guest cookie is left
      // in place so the conversation can still be claimed from the UI.
      logger.error({ err: error, userId: user.id }, 'guest migration failed during registration');
    }
  }

  sendData(res, { user: authService.toPublicUser(user), migration }, 201);
}

export async function login(req: Request, res: Response): Promise<void> {
  const input = req.body as z.infer<typeof loginSchema>;
  const { user, sessionToken } = await authService.login(input, req);
  sessionService.setSessionCookie(res, sessionToken);

  // Sign-in does *not* migrate automatically. An existing account may be signed
  // into on a shared or borrowed machine, where the guest conversation belongs
  // to someone else entirely; silently attaching it would be a data leak
  // disguised as a convenience. The client is told what is on offer and asks.
  const pendingGuestMigration = req.guest
    ? await describePendingMigration(req.guest.session)
    : null;

  sendData(res, { user: authService.toPublicUser(user), pendingGuestMigration });
}

export async function logout(req: Request, res: Response): Promise<void> {
  if (req.session) await sessionService.revokeSession(req.session.id);
  sessionService.clearSessionCookie(res);
  sendNoContent(res);
}

export async function logoutEverywhere(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const revoked = await sessionService.revokeAllSessions(user.id);
  sessionService.clearSessionCookie(res);
  sendData(res, { revoked });
}

export async function me(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  sendData(res, { user: authService.toPublicUser(user) });
}

export async function updateProfile(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const input = req.body as z.infer<typeof updateProfileSchema>;
  const updated = await authService.updateProfile(user.id, input);
  sendData(res, { user: authService.toPublicUser(updated) });
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const input = req.body as z.infer<typeof changePasswordSchema>;
  await authService.changePassword(user, input.currentPassword, input.newPassword);
  // Every session was revoked, including this one — issue a fresh one so the
  // user is not signed out of the tab they are currently using.
  const token = await sessionService.createSession(user.id, req);
  sessionService.setSessionCookie(res, token);
  sendNoContent(res);
}

export async function requestPasswordReset(req: Request, res: Response): Promise<void> {
  const input = req.body as z.infer<typeof requestPasswordResetSchema>;
  const result = await authService.requestPasswordReset(input.email);
  // Always the same response shape, whether or not the address exists.
  sendData(res, {
    message: 'If an account exists for that address, a reset link has been sent.',
    ...result,
  });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  const input = req.body as z.infer<typeof resetPasswordSchema>;
  await authService.resetPassword(input.token, input.password);
  sendNoContent(res);
}

export async function listSessions(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const sessions = await sessionService.listSessions(user.id);
  sendData(res, {
    sessions: sessions.map((session) => ({
      id: session.id,
      userAgent: session.userAgent,
      ipAddress: session.ipAddress,
      lastUsedAt: session.lastUsedAt.toISOString(),
      createdAt: session.createdAt.toISOString(),
      current: session.id === req.session?.id,
    })),
  });
}
