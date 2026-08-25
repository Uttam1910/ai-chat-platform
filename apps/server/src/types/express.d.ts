import type { Session, User } from '@prisma/client';
import type { Principal } from '../middleware/principal.js';
import type { ResolvedGuest } from '../modules/guest/guest.service.js';

declare global {
  namespace Express {
    interface Request {
      /** Present only after `requireAuth` (or `loadSession` on a signed-in user). */
      user?: User;
      session?: Session;
      /**
       * The anonymous visitor's session, when one is present. Deliberately
       * separate from `user`: a guest is never an authenticated principal, so
       * `requireAuth` continues to reject them.
       */
      guest?: ResolvedGuest;
      /** Set by `requirePrincipal` / `loadPrincipal`. */
      principal?: Principal;
    }
  }
}

export {};
