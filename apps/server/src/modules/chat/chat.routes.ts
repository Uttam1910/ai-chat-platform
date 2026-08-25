import { createRouter } from '../../lib/router.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { chatRateLimit } from '../../middleware/rate-limit.js';
import * as controller from './chat.controller.js';
import { continueBody, editBody, regenerateBody, runParam, sendMessageBody } from './chat.schemas.js';

export const chatRouter = createRouter();

chatRouter.use(requireAuth);

chatRouter.post('/stream', chatRateLimit, validate({ body: sendMessageBody }), controller.stream);
chatRouter.post(
  '/regenerate',
  chatRateLimit,
  validate({ body: regenerateBody }),
  controller.regenerate,
);
chatRouter.post(
  '/continue',
  chatRateLimit,
  validate({ body: continueBody }),
  controller.continueResponse,
);
chatRouter.post('/edit', chatRateLimit, validate({ body: editBody }), controller.edit);

chatRouter.get('/runs/:runId/stream', validate({ params: runParam }), controller.attachToRun);
chatRouter.post('/runs/:runId/cancel', validate({ params: runParam }), controller.cancel);
