import type { Session, User } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      /** Present only after `requireAuth` (or `loadSession` on a signed-in user). */
      user?: User;
      session?: Session;
    }
  }
}

export {};
