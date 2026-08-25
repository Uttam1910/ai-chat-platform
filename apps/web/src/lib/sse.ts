import { NetworkError, buildHeaders } from './api';
import type { ApiErrorBody } from '@/types/api';

/**
 * Server-Sent Events over `fetch`.
 *
 * `EventSource` cannot issue a POST or send a CSRF header, and the prompt
 * belongs in a request body rather than a URL. So the stream is read manually:
 * a small, well-defined parser is a fair trade for keeping the request shape
 * correct.
 */

export interface SseMessage {
  event: string;
  data: string;
}

export interface StreamOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
}

/** Thrown when the endpoint rejects before the stream opens. */
export class StreamStartError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: { field: string; message: string }[];

  constructor(status: number, body: ApiErrorBody['error']) {
    super(body.message);
    this.name = 'StreamStartError';
    this.status = status;
    this.code = body.code;
    this.details = body.details;
  }
}

export async function* streamSse(
  path: string,
  options: StreamOptions = {},
): AsyncGenerator<SseMessage> {
  const method = options.method ?? 'POST';

  let response: Response;
  try {
    const headers = buildHeaders(method, undefined, method !== 'GET');
    headers.set('Accept', 'text/event-stream');
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new NetworkError(error);
  }

  if (!response.ok) {
    let body: ApiErrorBody['error'];
    try {
      body = ((await response.json()) as ApiErrorBody).error;
    } catch {
      body = { code: 'INTERNAL_ERROR', message: 'The response could not be started.' };
    }
    throw new StreamStartError(response.status, body);
  }

  if (!response.body) throw new NetworkError('The server returned an empty stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Events are separated by a blank line. Anything after the last separator
      // is a partial event and stays in the buffer.
      let separator = buffer.indexOf('\n\n');
      while (separator !== -1) {
        const raw = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);

        const parsed = parseEvent(raw);
        if (parsed) yield parsed;

        separator = buffer.indexOf('\n\n');
      }
    }
  } finally {
    // Releasing the lock lets an aborted fetch tear the connection down cleanly.
    reader.releaseLock();
  }
}

function parseEvent(raw: string): SseMessage | null {
  let event = 'message';
  const dataLines: string[] = [];

  for (const line of raw.split('\n')) {
    // A leading colon marks a comment — the heartbeat uses these.
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }

  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join('\n') };
}

export function parseSseData<T>(message: SseMessage): T | null {
  try {
    return JSON.parse(message.data) as T;
  } catch {
    return null;
  }
}
