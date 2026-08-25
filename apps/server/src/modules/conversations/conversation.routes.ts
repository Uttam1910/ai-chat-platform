import { createRouter } from '../../lib/router.js';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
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

conversationRouter.use(requireAuth);

conversationRouter.get('/', validate({ query: listConversationsQuery }), controller.list);
conversationRouter.post('/', validate({ body: createConversationBody }), controller.create);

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
