import { Router, type IRouter, type RequestHandler, type RouterOptions } from 'express';

/**
 * A Router whose handlers may be `async`.
 *
 * Express 4 does not forward a rejected promise from a handler to `next()`:
 * the rejection becomes an unhandled rejection and the request hangs until the
 * client times out. Rather than rely on every route remembering to wrap itself
 * — the kind of discipline that holds until the one route that forgets — the
 * wrapping is applied once, here, to every handler registered on the router.
 */

function wrapHandler(handler: RequestHandler): RequestHandler {
  // Arity 4 marks an error-handling middleware; Express dispatches on that
  // signature, so it must be passed through untouched.
  if (handler.length === 4) return handler;

  const wrapped: RequestHandler = (req, res, next) => {
    try {
      const result = handler(req, res, next) as unknown;
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void (result as Promise<unknown>).catch(next);
      }
    } catch (error) {
      next(error);
    }
  };
  return wrapped;
}

const WRAPPED_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'] as const;

export function createRouter(options?: RouterOptions): IRouter {
  const router = Router(options);

  for (const method of WRAPPED_METHODS) {
    const original = router[method].bind(router) as (...args: unknown[]) => IRouter;
    (router as unknown as Record<string, unknown>)[method] = (...args: unknown[]): IRouter =>
      original(
        ...args.map((arg) =>
          typeof arg === 'function' ? wrapHandler(arg as RequestHandler) : arg,
        ),
      );
  }

  return router;
}

/**
 * Wraps a single handler. For the rare handler registered outside a
 * `createRouter` router — application-level middleware, for instance.
 */
export const asyncHandler = wrapHandler;
