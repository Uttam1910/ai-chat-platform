import { createRouter } from '../../lib/router.js';
import { loadPrincipal } from '../../middleware/principal.js';
import { AppError } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { listModelsForUser } from '../../ai/services/model-catalog.service.js';
import { guestModeEnabled, resolveGuestModel } from '../guest/guest.service.js';

export const modelRouter = createRouter();

/**
 * The model catalogue.
 *
 * The browser renders whatever this returns and sends back an id; the server
 * validates that id again on every completion. Nothing here is authoritative on
 * the client side.
 *
 * A guest sees exactly one entry — the model they will actually be served.
 * Showing them the full menu would advertise a choice they do not have, and
 * letting an anonymous caller pick the most expensive model on it is an obvious
 * way to burn budget.
 */
modelRouter.get('/', loadPrincipal, async (req, res) => {
  const isGuest = req.principal?.isGuest ?? false;

  if (!req.principal && !guestModeEnabled()) {
    throw new AppError('UNAUTHORIZED', 'You need to sign in to continue.');
  }

  const models = await listModelsForUser();

  if (isGuest || !req.principal) {
    // Anonymous callers are shown the guest model too — the composer needs a
    // name to display before the first message mints a session.
    let guestModelId: string | null = null;
    try {
      guestModelId = (await resolveGuestModel()).id;
    } catch {
      // No provider configured; fall through to an empty catalogue.
    }

    const visible = models.filter((model) => model.id === guestModelId);
    sendData(res, visible, 200, {
      anyAvailable: visible.some((model) => model.available),
      guestRestricted: true,
    });
    return;
  }

  sendData(res, models, 200, {
    anyAvailable: models.some((model) => model.available),
    guestRestricted: false,
  });
});
