import { createRouter } from '../../lib/router.js';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { sendData } from '../../lib/http.js';
import { currentUser } from '../../middleware/auth.js';
import { getUsageSummary } from './usage.service.js';

export const usageRouter = createRouter();

usageRouter.use(requireAuth);

usageRouter.get(
  '/',
  validate({ query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }) }),
  async (req, res) => {
    const user = currentUser(req);
    const days = (req.query as unknown as { days: number }).days;
    sendData(res, await getUsageSummary(user.id, days));
  },
);
