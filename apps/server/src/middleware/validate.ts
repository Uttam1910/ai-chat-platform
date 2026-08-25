import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';

/**
 * Request validation.
 *
 * The parsed result replaces the raw input, so handlers work with typed,
 * coerced, whitelisted data and never touch `req.body` directly.
 */
export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: ValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params);
      if (schemas.query) {
        // Express 4 exposes `req.query` as a normal writable property.
        req.query = schemas.query.parse(req.query);
      }
      if (schemas.body) req.body = schemas.body.parse(req.body);
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** Typed accessors so handlers avoid `as` casts. */
export function body<T extends ZodTypeAny>(req: Request, _schema: T): z.infer<T> {
  return req.body as z.infer<T>;
}
export function query<T extends ZodTypeAny>(req: Request, _schema: T): z.infer<T> {
  return req.query as z.infer<T>;
}
export function params<T extends ZodTypeAny>(req: Request, _schema: T): z.infer<T> {
  return req.params as z.infer<T>;
}
