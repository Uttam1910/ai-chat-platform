import pino from 'pino';
import { env } from '../config/env.js';

/**
 * Structured logging.
 *
 * `redact` is the safety net rather than the strategy — call sites are expected
 * not to pass secrets in the first place, but headers and bodies get logged by
 * accident, so the well-known carriers are stripped unconditionally.
 */
export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'atlas-server', env: env.NODE_ENV },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      'password',
      '*.password',
      '*.passwordHash',
      'apiKey',
      '*.apiKey',
      'token',
      '*.token',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
    ],
    censor: '[redacted]',
  },
  transport:
    env.isDevelopment && process.stdout.isTTY
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname,service,env' } }
      : undefined,
});

export type Logger = typeof logger;
