import type { Request, Response } from 'express';
import { sendData, sendNoContent } from '../../lib/http.js';
import { currentUser } from '../../middleware/auth.js';
import * as authService from './auth.service.js';
import * as sessionService from './session.service.js';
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
  sendData(res, { user: authService.toPublicUser(user) }, 201);
}

export async function login(req: Request, res: Response): Promise<void> {
  const input = req.body as z.infer<typeof loginSchema>;
  const { user, sessionToken } = await authService.login(input, req);
  sessionService.setSessionCookie(res, sessionToken);
  sendData(res, { user: authService.toPublicUser(user) });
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
