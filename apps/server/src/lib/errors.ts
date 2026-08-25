/**
 * Application error taxonomy.
 *
 * Every error that reaches a client goes through `AppError` so the response
 * shape is uniform and the message is one we chose deliberately. Anything else
 * is treated as an unexpected internal fault and sanitised.
 */

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'SESSION_EXPIRED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'RATE_LIMITED'
  | 'GUEST_LIMIT_REACHED'
  | 'GUEST_SESSION_EXPIRED'
  | 'GUEST_MODE_DISABLED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_TIMEOUT'
  | 'MODEL_UNAVAILABLE'
  | 'CONTEXT_TOO_LARGE'
  | 'CANCELLED'
  | 'INTERNAL_ERROR';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 422,
  UNAUTHORIZED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  // 403 rather than 402: nothing is being charged, the caller simply needs to
  // become someone. The client keys its conversion dialog off the code, not
  // the status.
  GUEST_LIMIT_REACHED: 403,
  GUEST_SESSION_EXPIRED: 401,
  GUEST_MODE_DISABLED: 403,
  PROVIDER_UNAVAILABLE: 503,
  PROVIDER_ERROR: 502,
  PROVIDER_RATE_LIMITED: 429,
  PROVIDER_TIMEOUT: 504,
  MODEL_UNAVAILABLE: 400,
  CONTEXT_TOO_LARGE: 413,
  CANCELLED: 499,
  INTERNAL_ERROR: 500,
};

export interface AppErrorOptions {
  /** Machine-readable detail safe to show a user (e.g. field errors). */
  details?: unknown;
  /** The underlying error. Logged, never serialised to the client. */
  cause?: unknown;
  /** Hint to the client that retrying may succeed. */
  retryable?: boolean;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;
  readonly retryable: boolean;
  readonly expected = true;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = options.details;
    this.retryable =
      options.retryable ?? (code === 'PROVIDER_RATE_LIMITED' || code === 'PROVIDER_TIMEOUT');
  }

  static badRequest(message: string, options?: AppErrorOptions) {
    return new AppError('BAD_REQUEST', message, options);
  }
  static unauthorized(message = 'You need to sign in to continue.', options?: AppErrorOptions) {
    return new AppError('UNAUTHORIZED', message, options);
  }
  static forbidden(message = 'You do not have access to this resource.', options?: AppErrorOptions) {
    return new AppError('FORBIDDEN', message, options);
  }
  static notFound(message = 'Not found.', options?: AppErrorOptions) {
    return new AppError('NOT_FOUND', message, options);
  }
  static conflict(message: string, options?: AppErrorOptions) {
    return new AppError('CONFLICT', message, options);
  }
  static internal(message = 'Something went wrong on our end.', options?: AppErrorOptions) {
    return new AppError('INTERNAL_ERROR', message, options);
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
