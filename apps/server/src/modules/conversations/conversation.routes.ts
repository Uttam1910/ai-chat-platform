import { createRouter } from '../../lib/router.js';
import { validate } from '../../middleware/validate.js';
import { requirePrincipal, requirePrincipalOrNotFound } from '../../middleware/principal.js';
import * as controller from './conversation.controller.js';
import {
  createConversationBody,
  exportQuery,
  listConversationsQuery,
  listMessagesQuery,
  updateConversationBody,
  uuidParam,
} from './conversation.schemas.js';

export const conversationRouter = createRouter();

// Guests own conversations too — through the same `userId` gate, because a
// guest's conversations hang off a shadow user row. There is one ownership
// check in the service, exercised identically by both kinds of caller.
//
// Collection routes answer 401 to an anonymous caller; by-id routes answer 404,
// so a stranger's link and a nonexistent id are indistinguishable.
conversationRouter.get('/', requirePrincipal, validate({ query: listConversationsQuery }), controller.list);
conversationRouter.post('/', requirePrincipal, validate({ body: createConversationBody }), controller.create);

conversationRouter.use('/:id', requirePrincipalOrNotFound);

conversationRouter.get('/:id', validate({ params: uuidParam }), controller.get);
conversationRouter.patch(
  '/:id',
  validate({ params: uuidParam, body: updateConversationBody }),
  controller.update,
);
conversationRouter.delete('/:id', validate({ params: uuidParam }), controller.remove);

conversationRouter.post('/:id/clear', validate({ params: uuidParam }), controller.clear);
conversationRouter.post('/:id/duplicate', validate({ params: uuidParam }), controller.duplicate);
conversationRouter.get(
  '/:id/export',
  validate({ params: uuidParam, query: exportQuery }),
  controller.exportOne,
);

conversationRouter.get(
  '/:id/messages',
  validate({ params: uuidParam, query: listMessagesQuery }),
  controller.messages,
);
