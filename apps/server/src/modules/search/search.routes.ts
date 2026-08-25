import { createRouter } from '../../lib/router.js';
import { z } from 'zod';
import { requireAuth, currentUser } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { sendData } from '../../lib/http.js';
import { searchConversations } from './search.service.js';

export const searchRouter = createRouter();

const searchQuery = z.object({
  q: z.string().trim().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

searchRouter.get('/', requireAuth, validate({ query: searchQuery }), async (req, res) => {
  const user = currentUser(req);
  const { q, limit } = req.query as unknown as z.infer<typeof searchQuery>;
  sendData(res, await searchConversations(user.id, q, limit), 200, { query: q });
});
