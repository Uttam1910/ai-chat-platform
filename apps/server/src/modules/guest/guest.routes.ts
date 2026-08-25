import { createRouter } from '../../lib/router.js';
import { validate } from '../../middleware/validate.js';
import { guestSessionRateLimit } from '../../middleware/rate-limit.js';
import * as controller from './guest.controller.js';
import { migrateBody } from './guest.controller.js';

export const guestRouter = createRouter();

/**
 * Open to anonymous callers by design — that is the point of the feature.
 * Every route here is either read-only or acts on the caller's *own* session,
 * derived from the cookie, never from the request body.
 */
guestRouter.get('/status', controller.status);
guestRouter.post('/migrate', guestSessionRateLimit, validate({ body: migrateBody }), controller.migrate);
guestRouter.post('/end', controller.end);
