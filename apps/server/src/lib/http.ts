import type { Response } from 'express';

/**
 * One response envelope for the whole API.
 *
 * Success: `{ data, meta? }`.  Failure: `{ error: { code, message, ... } }`.
 * The client can therefore branch on the presence of `error` alone.
 */

export interface ApiMeta {
  [key: string]: unknown;
}

export interface ApiSuccess<T> {
  data: T;
  meta?: ApiMeta;
}

export interface ApiFailure {
  error: {
    code: string;
    message: string;
    details?: unknown;
    retryable?: boolean;
    requestId?: string;
  };
}

export function sendData<T>(res: Response, data: T, status = 200, meta?: ApiMeta): Response {
  const body: ApiSuccess<T> = meta ? { data, meta } : { data };
  return res.status(status).json(body);
}

export function sendNoContent(res: Response): Response {
  return res.status(204).end();
}

export interface PageInfo {
  nextCursor: string | null;
  hasMore: boolean;
  total?: number;
}

/**
 * Cursor pagination helper. Callers fetch `limit + 1` rows; this trims the
 * probe row and reports whether more exist.
 */
export function paginate<T>(rows: T[], limit: number, cursorOf: (row: T) => string) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return {
    items,
    pageInfo: {
      hasMore,
      nextCursor: hasMore && last ? cursorOf(last) : null,
    } satisfies PageInfo,
  };
}
