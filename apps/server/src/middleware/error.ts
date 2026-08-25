import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import multer from 'multer';
import { AppError, isAppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { env } from '../config/env.js';
import type { ApiFailure } from '../lib/http.js';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError('NOT_FOUND', `No route matches ${req.method} ${req.path}.`));
}

/** Maps framework/library errors onto the application taxonomy. */
function normalise(error: unknown): AppError {
  if (isAppError(error)) return error;

  if (error instanceof ZodError) {
    return new AppError('VALIDATION_ERROR', 'Some fields need attention.', {
      cause: error,
      details: error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new AppError('PAYLOAD_TOO_LARGE', 'That file is larger than the upload limit.', {
        cause: error,
      });
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return new AppError('BAD_REQUEST', 'Too many files in one upload.', { cause: error });
    }
    return new AppError('BAD_REQUEST', 'That upload could not be processed.', { cause: error });
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    switch (error.code) {
      case 'P2002':
        return new AppError('CONFLICT', 'That record already exists.', { cause: error });
      case 'P2025':
        return new AppError('NOT_FOUND', 'That record no longer exists.', { cause: error });
      case 'P2003':
        return new AppError('BAD_REQUEST', 'That operation references something that is missing.', {
          cause: error,
        });
      default:
        return AppError.internal('A database error occurred.', { cause: error });
    }
  }

  if (error instanceof Prisma.PrismaClientInitializationError) {
    return new AppError('INTERNAL_ERROR', 'The service is temporarily unavailable.', {
      cause: error,
      retryable: true,
    });
  }

  // express.json() surfaces malformed bodies as a SyntaxError with `.body`.
  if (error instanceof SyntaxError && 'body' in error) {
    return new AppError('BAD_REQUEST', 'The request body is not valid JSON.', { cause: error });
  }

  if (typeof error === 'object' && error !== null && 'type' in error) {
    if ((error as { type: string }).type === 'entity.too.large') {
      return new AppError('PAYLOAD_TOO_LARGE', 'That request is too large.', { cause: error });
    }
  }

  return AppError.internal(undefined, { cause: error });
}

/**
 * Terminal error handler.
 *
 * Clients receive a curated code and message. Stack traces, provider payloads
 * and SQL never cross the boundary — they go to the log, keyed by request id.
 */
export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    // A streaming response already began; let Express tear the socket down.
    next(error);
    return;
  }

  const appError = normalise(error);
  const cause = (appError.cause ?? error) as unknown;

  const logPayload = {
    requestId: String(req.id),
    userId: req.user?.id,
    route: `${req.method} ${req.route?.path ?? req.path}`,
    status: appError.status,
    errorCategory: appError.code,
    err: cause,
  };

  if (appError.status >= 500) {
    logger.error(logPayload, appError.message);
  } else {
    logger.warn(logPayload, appError.message);
  }

  const body: ApiFailure = {
    error: {
      code: appError.code,
      message: appError.message,
      requestId: String(req.id),
      ...(appError.details !== undefined ? { details: appError.details } : {}),
      ...(appError.retryable ? { retryable: true } : {}),
    },
  };

  // Only in development, and only for genuine 500s, is the cause echoed back.
  if (!env.isProduction && appError.status >= 500 && cause instanceof Error) {
    (body.error as Record<string, unknown>).debug = {
      name: cause.name,
      message: cause.message,
    };
  }

  res.status(appError.status).json(body);
}
