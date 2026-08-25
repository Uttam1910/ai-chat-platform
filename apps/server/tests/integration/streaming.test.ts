import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devProviderPacing } from '../../src/ai/providers/dev.provider.js';
import { prisma } from '../../src/lib/prisma.js';
import { parseSse, registerUser, TEST_MODEL_ID } from '../helpers.js';
import { getRunByMessage } from '../../src/modules/chat/run-registry.js';

/**
 * Streaming resilience.
 *
 * The behaviours here are what separate a demo from something usable: an answer
 * survives the client going away, a stop is a deliberate act that still commits
 * what was produced, and a reconnect can pick the answer back up.
 */

/**
 * Dispatches a supertest request immediately and returns a promise for it.
 *
 * A supertest `Test` is lazy — it only sends when it is `then`-ed. These tests
 * need the request in flight *before* they act on it, so the promise chain is
 * started here rather than at the eventual `await`.
 */
function dispatch<T extends PromiseLike<unknown>>(test: T): T {
  return test.then((response) => response) as unknown as T;
}

// Hold each run open long enough for a cancel or a re-attach to land.
const ORIGINAL_PACING = devProviderPacing.chunkDelayMs;
beforeAll(() => {
  devProviderPacing.chunkDelayMs = 20;
});
afterAll(() => {
  devProviderPacing.chunkDelayMs = ORIGINAL_PACING;
});

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition not met within timeout');
}

/**
 * Waits for the assistant row *and* its run.
 *
 * The row is committed by the send transaction; the run is registered
 * immediately afterwards. Waiting only for the row would occasionally observe
 * that gap and find no run to act on.
 */
async function waitForRun(): Promise<{ messageId: string; runId: string }> {
  let messageId = '';
  let runId = '';

  await waitFor(async () => {
    const message = await prisma.message.findFirst({
      where: { role: 'ASSISTANT' },
      orderBy: { createdAt: 'desc' },
    });
    if (!message) return false;
    const run = getRunByMessage(message.id);
    if (!run) return false;
    messageId = message.id;
    runId = run.id;
    return true;
  });

  return { messageId, runId };
}

describe('cancellation', () => {
  it('stops generation and commits the partial answer as CANCELLED', async () => {
    const user = await registerUser();

    // In flight, but not awaited — the cancel has to land mid-stream.
    const pending = dispatch(
      user.client.agent
        .post('/api/chat/stream')
        .set('X-CSRF-Token', user.client.csrfToken)
        .send({ message: 'Describe B-trees at length.', modelId: TEST_MODEL_ID }),
    );

    // Wait for the assistant row to exist, then find its run.
    const { messageId, runId } = await waitForRun();

    const cancelled = await user.client.agent
      .post(`/api/chat/runs/${runId}/cancel`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(200);
    expect(cancelled.body.data.cancelled).toBe(true);

    const response = await pending;
    const events = parseSse(response.text);
    const done = events.find((entry) => entry.event === 'done')!.data as { status: string };
    expect(done.status).toBe('CANCELLED');

    // Whatever had been produced is kept, not discarded.
    const stored = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { parts: true },
    });
    expect(stored.status).toBe('CANCELLED');
    expect(stored.finishReason).toBe('cancelled');

    // A cancelled turn is still accounted for.
    const usage = await prisma.usageRecord.findFirstOrThrow({ where: { messageId } });
    expect(usage.status).toBe('CANCELLED');
  });

  it('treats cancelling an unknown run as a no-op, not an error', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/chat/runs/00000000-0000-4000-8000-000000000000/cancel')
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(200);

    expect(response.body.data.cancelled).toBe(false);
    expect(response.body.data.reason).toBe('not_running');
  });

  it('refuses to cancel another user’s run', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();

    const pending = dispatch(
      owner.client.agent
        .post('/api/chat/stream')
        .set('X-CSRF-Token', owner.client.csrfToken)
        .send({ message: 'A long answer please', modelId: TEST_MODEL_ID }),
    );

    const { runId } = await waitForRun();

    await attacker.client.agent
      .post(`/api/chat/runs/${runId}/cancel`)
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .expect(404);

    const response = await pending;
    // The owner's stream was unaffected.
    const done = parseSse(response.text).find((e) => e.event === 'done')!.data as { status: string };
    expect(done.status).toBe('COMPLETE');
  });
});

describe('reconnection', () => {
  it('replays buffered output when re-attaching to a live run', async () => {
    const user = await registerUser();

    const pending = dispatch(
      user.client.agent
        .post('/api/chat/stream')
        .set('X-CSRF-Token', user.client.csrfToken)
        .send({ message: 'Explain multiversion concurrency control.', modelId: TEST_MODEL_ID }),
    );

    const { runId } = await waitForRun();

    const reattached = await user.client.agent
      .get(`/api/chat/runs/${runId}/stream`)
      .expect(200);

    const events = parseSse(reattached.text);
    expect(events.find((entry) => entry.event === 'start')).toBeDefined();
    expect(events.find((entry) => entry.event === 'done')).toBeDefined();

    const replayed = events
      .filter((entry) => entry.event === 'delta')
      .map((entry) => (entry.data as { text: string }).text)
      .join('');

    const original = await pending;
    const originalText = parseSse(original.text)
      .filter((entry) => entry.event === 'delta')
      .map((entry) => (entry.data as { text: string }).text)
      .join('');

    // The re-attached client sees the answer from the beginning, not from
    // wherever it happened to join.
    expect(replayed).toBe(originalText);
  });

  it('reports a run that has already finished as gone', async () => {
    const user = await registerUser();
    await user.client.agent
      .get('/api/chat/runs/00000000-0000-4000-8000-000000000000/stream')
      .expect(404);
  });

  it('finishes and persists even when the client disconnects', async () => {
    const user = await registerUser();

    const req = user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'Explain vacuum and bloat.', modelId: TEST_MODEL_ID });

    // A rejection is the expected outcome of aborting; swallow it.
    const pending = dispatch(req).catch(() => undefined);

    const { messageId } = await waitForRun();

    // Drop the connection mid-answer, exactly as a browser refresh would.
    req.abort();
    await pending;

    // Generation is not tied to the request: it runs to completion and the
    // finished answer is still committed.
    await waitFor(async () => {
      const message = await prisma.message.findUnique({ where: { id: messageId } });
      return message?.status === 'COMPLETE';
    }, 15_000);

    const stored = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { parts: true },
    });
    expect(stored.status).toBe('COMPLETE');
    expect(stored.finishReason).toBe('stop');
    expect(stored.parts.map((part) => part.text).join('').length).toBeGreaterThan(50);

    // And the usage record was written despite nobody listening.
    const usage = await prisma.usageRecord.findFirst({ where: { messageId } });
    expect(usage?.status).toBe('SUCCESS');
  });
});

describe('SSE framing', () => {
  it('emits well-formed events with a terminal event last', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'Short question', modelId: TEST_MODEL_ID })
      .expect(200);

    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toContain('no-cache');
    expect(response.headers['x-accel-buffering']).toBe('no');

    // Every data line must be valid JSON on a single line.
    for (const line of response.text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      expect(() => JSON.parse(line.slice(5).trim())).not.toThrow();
    }

    const events = parseSse(response.text);
    expect(events[0].event).toBe('start');
    expect(['done', 'error']).toContain(events[events.length - 1].event);
  });
});
