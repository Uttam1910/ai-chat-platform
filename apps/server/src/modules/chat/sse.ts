import type { Request, Response } from 'express';

/**
 * Server-Sent Events writer.
 *
 * SSE is used rather than WebSockets because the traffic is one-directional and
 * SSE survives proxies, reconnects and HTTP/2 without extra machinery. The
 * stream is opened with a POST (read on the client with `fetch` + a stream
 * reader) so the prompt travels in the body instead of a URL.
 */

export interface SseStream {
  send(event: string, data: unknown): boolean;
  comment(text: string): void;
  close(): void;
  readonly closed: boolean;
}

const HEARTBEAT_MS = 15_000;

export function openSseStream(req: Request, res: Response): SseStream {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // Defeats response buffering in nginx, which would otherwise hold the stream.
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let closed = false;

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, HEARTBEAT_MS);
  // Do not hold the event loop open for a heartbeat alone.
  heartbeat.unref?.();

  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
  };

  req.on('close', finish);
  res.on('close', finish);

  return {
    get closed() {
      return closed;
    },
    send(event, data) {
      if (closed) return false;
      // A single data line keeps parsing trivial; JSON never contains a raw newline.
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    },
    comment(text) {
      if (!closed) res.write(`: ${text}\n\n`);
    },
    close() {
      if (closed) return;
      finish();
      res.end();
    },
  };
}
