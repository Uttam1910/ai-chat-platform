import { describe, expect, it, vi, beforeEach } from 'vitest';
import { StreamStartError, parseSseData, streamSse } from '../sse';

/**
 * SSE parsing.
 *
 * The parser must be correct across arbitrary chunk boundaries: a TCP read can
 * split an event anywhere, including in the middle of a JSON payload or between
 * the two newlines that terminate it. These tests feed it deliberately awkward
 * splits, because that is exactly what happens in production and never happens
 * in a happy-path demo.
 */

function mockStream(chunks: string[], status = 200): void {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });

  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () => new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } }),
    ),
  );
}

async function collect(): Promise<{ event: string; data: string }[]> {
  const results = [];
  for await (const message of streamSse('/chat/stream', { body: {} })) results.push(message);
  return results;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'atlas_csrf=test-token';
});

describe('streamSse', () => {
  it('parses well-formed events', async () => {
    mockStream([
      'event: start\ndata: {"runId":"r1"}\n\n',
      'event: delta\ndata: {"text":"Hello"}\n\n',
      'event: done\ndata: {"status":"COMPLETE"}\n\n',
    ]);

    const events = await collect();
    expect(events.map((e) => e.event)).toEqual(['start', 'delta', 'done']);
    expect(parseSseData<{ text: string }>(events[1])!.text).toBe('Hello');
  });

  it('reassembles an event split across chunk boundaries', async () => {
    // Split inside the event name, inside the JSON, and between the newlines.
    mockStream(['eve', 'nt: del', 'ta\ndata: {"te', 'xt":"frag', 'mented"}\n', '\n']);

    const events = await collect();
    expect(events).toHaveLength(1);
    expect(parseSseData<{ text: string }>(events[0])!.text).toBe('fragmented');
  });

  it('handles several events arriving in one chunk', async () => {
    mockStream([
      'event: delta\ndata: {"text":"a"}\n\nevent: delta\ndata: {"text":"b"}\n\nevent: delta\ndata: {"text":"c"}\n\n',
    ]);

    const events = await collect();
    expect(events.map((e) => parseSseData<{ text: string }>(e)!.text)).toEqual(['a', 'b', 'c']);
  });

  it('ignores heartbeat comments', async () => {
    mockStream([': ping\n\n', 'event: delta\ndata: {"text":"x"}\n\n', ': ping\n\n']);

    const events = await collect();
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('delta');
  });

  it('drops a trailing partial event rather than emitting garbage', async () => {
    mockStream(['event: delta\ndata: {"text":"complete"}\n\n', 'event: delta\ndata: {"text":"trunc']);

    const events = await collect();
    expect(events).toHaveLength(1);
    expect(parseSseData<{ text: string }>(events[0])!.text).toBe('complete');
  });

  it('preserves multi-byte characters split across chunks', async () => {
    const encoder = new TextEncoder();
    const full = encoder.encode('event: delta\ndata: {"text":"café — 日本語"}\n\n');
    // Split at a byte that is mid-character.
    const cut = 30;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(full.slice(0, cut));
        controller.enqueue(full.slice(cut));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(body, { status: 200 })));

    const events = await collect();
    expect(parseSseData<{ text: string }>(events[0])!.text).toBe('café — 日本語');
  });

  it('throws a typed error when the endpoint rejects before streaming', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 'MODEL_UNAVAILABLE', message: 'No such model.' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    await expect(collect()).rejects.toThrowError(StreamStartError);
    await expect(collect()).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE', status: 400 });
  });

  it('attaches the CSRF header to a POST stream', async () => {
    mockStream(['event: done\ndata: {}\n\n']);
    await collect();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn<typeof fetch>>;
    const init = fetchMock.mock.calls[0][1]!;
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('test-token');
    expect((init.headers as Headers).get('Accept')).toBe('text/event-stream');
  });

  it('returns null for a data payload that is not JSON', () => {
    expect(parseSseData({ event: 'delta', data: 'not json' })).toBeNull();
  });
});
