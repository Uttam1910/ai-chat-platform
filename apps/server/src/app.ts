import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { apiRouter } from './routes.js';
import { httpLogger, requestId } from './middleware/request-context.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { loadSession } from './middleware/auth.js';
import { loadGuest } from './middleware/principal.js';
import { issueCsrfToken, requireCsrf } from './middleware/csrf.js';
import { apiRateLimit } from './middleware/rate-limit.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp(): Express {
  const app = express();

  // Required for correct client IPs (and therefore rate limiting) behind a
  // proxy. Kept to one hop rather than `true`, which would trust any
  // X-Forwarded-For a client sends.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(httpLogger);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // Vite injects styles at runtime in development.
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", env.APP_URL],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      // The API never embeds third-party content; COEP would only break uploads.
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: env.COOKIE_SECURE ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );

  app.use(
    cors({
      // An explicit allow-list. `credentials` with a wildcard origin is both
      // invalid and dangerous, so the origin is echoed only when it matches.
      origin: (origin, callback) => {
        if (!origin || origin === env.APP_URL || origin === env.API_URL) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      exposedHeaders: ['X-Request-Id'],
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(cookieParser());

  app.use(issueCsrfToken);
  app.use(loadSession);
  // Runs after `loadSession` so an authenticated user always wins: a guest
  // cookie held by a signed-in visitor is read (to offer migration) but is
  // never used as an identity.
  app.use(loadGuest);

  app.use('/api', apiRateLimit, requireCsrf, apiRouter);

  // In production the built SPA is served from the same origin, which keeps
  // cookies first-party and removes CORS from the deployment entirely.
  const clientDist = path.resolve(here, '../../web/dist');
  if (env.isProduction && fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1y', etag: true }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
