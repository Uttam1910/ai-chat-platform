import { createRouter } from '../../lib/router.js';
import { z } from 'zod';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { sendData } from '../../lib/http.js';
import { getSettings, updateSettings } from './settings.service.js';

export const settingsRouter = createRouter();

const updateSettingsBody = z
  .object({
    theme: z.enum(['LIGHT', 'DARK', 'SYSTEM']).optional(),
    defaultModelId: z.string().max(120).nullable().optional(),
    systemPrompt: z.string().max(8000).nullable().optional(),
    temperature: z.number().min(0).max(2).nullable().optional(),
    sendOnEnter: z.boolean().optional(),
    showTokenUsage: z.boolean().optional(),
    reducedMotion: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one setting to update.',
  });

settingsRouter.use(requireAuth);

settingsRouter.get('/', async (req, res) => {
  sendData(res, await getSettings(currentUser(req).id));
});

settingsRouter.patch('/', validate({ body: updateSettingsBody }), async (req, res) => {
  const input = req.body as z.infer<typeof updateSettingsBody>;
  sendData(res, await updateSettings(currentUser(req).id, input));
});
