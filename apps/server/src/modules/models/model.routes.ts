import { createRouter } from '../../lib/router.js';
import { requireAuth } from '../../middleware/auth.js';
import { sendData } from '../../lib/http.js';
import { listModelsForUser } from '../../ai/services/model-catalog.service.js';

export const modelRouter = createRouter();

/**
 * The model catalogue.
 *
 * The browser renders whatever this returns and sends back an id; the server
 * validates that id again on every completion. Nothing here is authoritative on
 * the client side.
 */
modelRouter.get('/', requireAuth, async (_req, res) => {
  const models = await listModelsForUser();
  sendData(res, models, 200, {
    anyAvailable: models.some((model) => model.available),
  });
});
