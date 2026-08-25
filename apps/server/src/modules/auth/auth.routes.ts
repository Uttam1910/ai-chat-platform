import { createRouter } from '../../lib/router.js';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { authRateLimit } from '../../middleware/rate-limit.js';
import * as controller from './auth.controller.js';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  updateProfileSchema,
} from './auth.schemas.js';

export const authRouter = createRouter();

authRouter.post(
  '/register',
  authRateLimit,
  validate({ body: registerSchema }),
  controller.register,
);
authRouter.post('/login', authRateLimit, validate({ body: loginSchema }), controller.login);
authRouter.post('/logout', controller.logout);

authRouter.post(
  '/password/forgot',
  authRateLimit,
  validate({ body: requestPasswordResetSchema }),
  controller.requestPasswordReset,
);
authRouter.post(
  '/password/reset',
  authRateLimit,
  validate({ body: resetPasswordSchema }),
  controller.resetPassword,
);

authRouter.get('/me', requireAuth, controller.me);
authRouter.patch(
  '/me',
  requireAuth,
  validate({ body: updateProfileSchema }),
  controller.updateProfile,
);
authRouter.post(
  '/password/change',
  requireAuth,
  authRateLimit,
  validate({ body: changePasswordSchema }),
  controller.changePassword,
);
authRouter.get('/sessions', requireAuth, controller.listSessions);
authRouter.post('/sessions/revoke-all', requireAuth, controller.logoutEverywhere);
