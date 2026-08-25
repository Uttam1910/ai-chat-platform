import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { pinoHttp, type Options } from 'pino-http';
import { logger } from '../lib/logger.js';
import { env } from '../config/env.js';

/** Attaches a request id and echoes it back so clients can quote it in reports. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

/**
 * Structured access logging.
 *
 * Message bodies are never logged — only the route, status, duration and the
 * identity of the caller, which is what an operator actually needs.
 */
const httpLoggerOptions: Options = {
  logger,
  genReqId: (req) => (req as Request).id,
  autoLogging: {
    ignore: (req) => req.url === '/api/health' || req.url === '/api/health/ready',
  },
  customLogLevel(_req, res, err) {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return env.isDevelopment ? 'debug' : 'info';
  },
  customProps(req) {
    return { userId: (req as Request).user?.id };
  },
  serializers: {
    req(req) {
      return { id: req.id, method: req.method, url: req.url };
    },
    res(res) {
      return { statusCode: res.statusCode };
    },
  },
};

export const httpLogger = pinoHttp(httpLoggerOptions);
