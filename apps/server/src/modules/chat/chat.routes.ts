import { createRouter } from '../../lib/router.js';
import { ensureGuestPrincipal, requirePrincipal } from '../../middleware/principal.js';
import { validate } from '../../middleware/validate.js';
import { chatRateLimit, guestChatRateLimit } from '../../middleware/rate-limit.js';
import type { NextFunction, Request, Response } from 'express';
import * as controller from './chat.controller.js';
import { continueBody, editBody, regenerateBody, runParam, sendMessageBody } from './chat.schemas.js';

export const chatRouter = createRouter();

/**
 * Chat serves both account holders and guests.
 *
 * The *only* widening from the previous authenticated-only surface is that
 * these routes accept a guest principal. Ownership is still resolved from the
 * server-side session in every case; nothing is read from the request body.
 * Every other module continues to use `requireAuth` and is untouched.
 */

/** Applies the guest budget to guests and the normal budget to everyone else. */
function budget(req: Request, res: Response, next: NextFunction): void {
  const limiter = req.principal?.isGuest ? guestChatRateLimit : chatRateLimit;
  limiter(req, res, next);
}

// Generating routes mint a guest session when the caller is anonymous, so a
// visitor's first message just works.
//
// `validate` runs *before* `ensureGuestPrincipal` on purpose: a malformed
// request must not leave a session row behind, or spraying junk would be a
// cheap way to fill the table. The budget check runs after, because it needs to
// know whether the caller turned out to be a guest.
chatRouter.post(
  '/stream',
  validate({ body: sendMessageBody }),
  ensureGuestPrincipal,
  budget,
  controller.stream,
);
chatRouter.post(
  '/regenerate',
  validate({ body: regenerateBody }),
  ensureGuestPrincipal,
  budget,
  controller.regenerate,
);
chatRouter.post(
  '/continue',
  validate({ body: continueBody }),
  ensureGuestPrincipal,
  budget,
  controller.continueResponse,
);
chatRouter.post(
  '/edit',
  validate({ body: editBody }),
  ensureGuestPrincipal,
  budget,
  controller.edit,
);

// Run routes act on something that already exists, so they never mint a
// session — an anonymous caller here has nothing to attach to.
chatRouter.get(
  '/runs/:runId/stream',
  requirePrincipal,
  validate({ params: runParam }),
  controller.attachToRun,
);
chatRouter.post(
  '/runs/:runId/cancel',
  requirePrincipal,
  validate({ params: runParam }),
  controller.cancel,
);
