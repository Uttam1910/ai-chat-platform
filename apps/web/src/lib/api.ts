import type { ApiEnvelope, ApiErrorBody } from '@/types/api';

/**
 * The HTTP client.
 *
 * Every request goes through here so three things are guaranteed: cookies are
 * sent, the CSRF header is attached to state-changing calls, and a failure
 * arrives as a typed `ApiError` with a message that is safe to show a user.
 */

const CSRF_COOKIE = 'atlas_csrf';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: { field: string; message: string }[];
  readonly retryable: boolean;
  readonly requestId?: string;

  constructor(status: number, body: ApiErrorBody['error']) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code;
    this.details = body.details;
    this.retryable = body.retryable ?? false;
    this.requestId = body.requestId;
  }

  /** Maps a field name to its first validation message, for inline form errors. */
  fieldErrors(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const detail of this.details ?? []) {
      if (!result[detail.field]) result[detail.field] = detail.message;
    }
    return result;
  }

  get isAuthError(): boolean {
    return this.code === 'UNAUTHORIZED' || this.code === 'SESSION_EXPIRED';
  }
}

/** A failure before the server was reached — offline, DNS, aborted socket. */
export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super('Could not reach the server. Check your connection and try again.');
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

export function readCsrfToken(): string {
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${CSRF_COOKIE}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /** Sends FormData verbatim instead of JSON-encoding. */
  formData?: FormData;
}

export function buildHeaders(method: string, extra?: HeadersInit, json = true): Headers {
  const headers = new Headers(extra);
  if (json) headers.set('Content-Type', 'application/json');
  headers.set('Accept', 'application/json');
  if (!SAFE_METHODS.has(method.toUpperCase())) {
    headers.set('X-CSRF-Token', readCsrfToken());
  }
  return headers;
}

async function toError(response: Response): Promise<ApiError> {
  let body: ApiErrorBody['error'];
  try {
    body = ((await response.json()) as ApiErrorBody).error;
  } catch {
    body = {
      code: 'INTERNAL_ERROR',
      message:
        response.status >= 500
          ? 'The server ran into a problem. Please try again.'
          : 'That request could not be completed.',
    };
  }
  return new ApiError(response.status, body);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const isForm = Boolean(options.formData);

  let response: Response;
  try {
    response = await fetch(path.startsWith('/') ? `/api${path}` : `/api/${path}`, {
      ...options,
      method,
      credentials: 'same-origin',
      headers: buildHeaders(method, options.headers, !isForm),
      body: isForm
        ? options.formData
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new NetworkError(error);
  }

  if (!response.ok) throw await toError(response);
  if (response.status === 204) return undefined as T;

  const payload = (await response.json()) as ApiEnvelope<T>;
  return payload.data;
}

/** Variant that also surfaces the `meta` block (pagination, flags). */
export async function requestWithMeta<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiEnvelope<T>> {
  const method = options.method ?? 'GET';
  let response: Response;
  try {
    response = await fetch(path.startsWith('/') ? `/api${path}` : `/api/${path}`, {
      ...options,
      method,
      credentials: 'same-origin',
      headers: buildHeaders(method, options.headers),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new NetworkError(error);
  }

  if (!response.ok) throw await toError(response);
  return (await response.json()) as ApiEnvelope<T>;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'DELETE' }),
  upload: <T>(path: string, formData: FormData, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', formData }),
};

/** Turns any thrown value into a sentence worth showing a user. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) return error.message;
  if (error instanceof Error && error.name === 'AbortError') return 'Request cancelled.';
  return 'Something went wrong. Please try again.';
}
