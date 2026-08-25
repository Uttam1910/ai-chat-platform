import type { Request } from 'express';
import type { User } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../../lib/crypto.js';
import { env } from '../../config/env.js';
import { createSession, revokeAllSessions } from './session.service.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/**
 * A real scrypt hash of a random value, computed once on first use. Exists only
 * to equalise sign-in timing for unknown email addresses.
 */
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(generateToken(16));
  return dummyHash;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export function toPublicUser(user: User): PublicUser {
  if (user.kind !== 'REGISTERED' || !user.email) {
    // Serialising a guest as an account holder would mean a guest identity had
    // leaked into an authenticated response. Fail loudly rather than emit it.
    throw AppError.internal('Cannot serialise a non-registered user as an account.');
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarColor: user.avatarColor,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/**
 * Registration.
 *
 * The user row and their settings row are created in one transaction so a
 * partially-provisioned account can never exist.
 */
export async function register(input: RegisterInput, req: Request) {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw AppError.conflict('An account with that email already exists.');
  }

  const passwordHash = await hashPassword(input.password);

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: input.email,
        name: input.name,
        kind: 'REGISTERED',
        passwordHash,
        lastLoginAt: new Date(),
      },
    });
    await tx.userSettings.create({ data: { userId: created.id } });
    return created;
  });

  const token = await createSession(user.id, req);
  logger.info({ userId: user.id }, 'user registered');
  return { user, sessionToken: token };
}

/**
 * Sign-in.
 *
 * A missing account still pays the cost of a password verification against a
 * dummy hash, so response timing does not reveal whether an email is registered.
 */
export async function login(input: LoginInput, req: Request) {
  // `kind` is in the filter as well as the CHECK constraint: a guest has a NULL
  // email so could never match anyway, but sign-in is not the place to rely on
  // a single layer.
  const user = await prisma.user.findFirst({
    where: { email: input.email, kind: 'REGISTERED' },
  });

  if (!user?.passwordHash) {
    // Pay the same KDF cost as a real check so response timing does not reveal
    // whether an address is registered.
    await verifyPassword(input.password, await getDummyHash());
    throw new AppError('UNAUTHORIZED', 'That email or password is incorrect.');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    logger.warn({ userId: user.id }, 'failed sign-in attempt');
    throw new AppError('UNAUTHORIZED', 'That email or password is incorrect.');
  }

  if (user.status !== 'ACTIVE') {
    throw new AppError('FORBIDDEN', 'This account has been suspended.');
  }

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const token = await createSession(user.id, req);
  logger.info({ userId: user.id }, 'user signed in');
  return { user, sessionToken: token };
}


export async function changePassword(user: User, currentPassword: string, newPassword: string) {
  if (!user.passwordHash) {
    throw new AppError('UNAUTHORIZED', 'This account cannot change its password.');
  }
  const valid = await verifyPassword(currentPassword, user.passwordHash);
  if (!valid) {
    throw new AppError('UNAUTHORIZED', 'Your current password is incorrect.');
  }

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });

  // Changing a password invalidates every other session.
  const revoked = await revokeAllSessions(user.id);
  logger.info({ userId: user.id, revoked }, 'password changed');
}

/**
 * Password reset request.
 *
 * Always resolves successfully so the endpoint cannot be used to enumerate
 * registered addresses. The delivery channel is pluggable: today the link is
 * logged (and returned in development) rather than emailed, because no mail
 * transport is configured — see docs/auth.md.
 */
export async function requestPasswordReset(email: string): Promise<{ resetUrl?: string }> {
  const user = await prisma.user.findFirst({ where: { email, kind: 'REGISTERED' } });
  if (!user || user.status !== 'ACTIVE') return {};

  const token = generateToken(32);

  await prisma.$transaction(async (tx) => {
    // One live token per user.
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });
  });

  const resetUrl = `${env.APP_URL}/reset-password?token=${token}`;
  logger.info({ userId: user.id }, 'password reset requested');

  // The raw link is only ever handed back outside production.
  return env.isProduction ? {} : { resetUrl };
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now()) {
    throw new AppError('BAD_REQUEST', 'That reset link is invalid or has expired.');
  }

  const passwordHash = await hashPassword(newPassword);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    await tx.passwordResetToken.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });
  });

  await revokeAllSessions(record.userId);
  logger.info({ userId: record.userId }, 'password reset completed');
}

export async function updateProfile(
  userId: string,
  data: { name?: string; avatarColor?: string },
): Promise<User> {
  return prisma.user.update({ where: { id: userId }, data });
}
