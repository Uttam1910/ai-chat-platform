import { createRouter } from '../../lib/router.js';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { currentPrincipal, requirePrincipalOrNotFound } from '../../middleware/principal.js';
import { validate } from '../../middleware/validate.js';
import { sendData, sendNoContent } from '../../lib/http.js';
import { AppError } from '../../lib/errors.js';
import { messageInclude, serializeMessage, type MessageWithRelations } from './message.serializer.js';

export const messageRouter = createRouter();

messageRouter.use(requirePrincipalOrNotFound);

const idParam = z.object({ id: z.string().uuid() });

/**
 * Fetch one message.
 *
 * Used by the client to reconcile after a stream ends or a tab reconnects —
 * the database is the source of truth, not the accumulated deltas.
 */
messageRouter.get('/:id', validate({ params: idParam }), async (req, res) => {
  const principal = currentPrincipal(req);
  const message = await prisma.message.findFirst({
    where: { id: req.params.id, conversation: { userId: principal.userId, deletedAt: null } },
    include: messageInclude,
  });
  if (!message) throw AppError.notFound('That message could not be found.');
  sendData(res, serializeMessage(message as MessageWithRelations));
});

/** Deletes one message. Used to discard a failed assistant turn. */
messageRouter.delete('/:id', validate({ params: idParam }), async (req, res) => {
  const principal = currentPrincipal(req);
  const message = await prisma.message.findFirst({
    where: { id: req.params.id, conversation: { userId: principal.userId, deletedAt: null } },
  });
  if (!message) throw AppError.notFound('That message could not be found.');

  await prisma.$transaction([
    prisma.message.delete({ where: { id: message.id } }),
    prisma.conversation.update({
      where: { id: message.conversationId },
      data: { messageCount: { decrement: 1 } },
    }),
  ]);
  sendNoContent(res);
});
