import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { env } from '../../src/config/env.js';
import { rateLimitTestControls } from '../../src/middleware/rate-limit.js';
import { createVisitor, guestSessionOf, parseSse, registerUser, sendChat } from '../helpers.js';
import { devProviderPacing } from '../../src/ai/providers/dev.provider.js';
import { getRunByMessage } from '../../src/modules/chat/run-registry.js';

/**
 * Abuse resistance, and streaming parity.
 *
 * The message limit stops one visitor consuming a lot. Rate limiting stops one
 * visitor consuming a lot *quickly*, and stops the obvious workaround of
 * minting fresh sessions to farm allowances. They are different controls and
 * both are needed.
 */

beforeEach(() => {
  // Each case starts with a full budget; the window is otherwise process-wide.
  rateLimitTestControls.reset();
});

afterEach(() => {
  rateLimitTestControls.enforceInTests = false;
  rateLimitTestControls.reset();
});

describe('guest rate limiting', () => {
  it('throttles a burst of guest completions', async () => {
    rateLimitTestControls.enforceInTests = true;

    const visitor = await createVisitor();
    const statuses: number[] = [];

    // Comfortably more requests than the configured per-window budget.
    for (let i = 0; i < env.GUEST_CHAT_RATE_LIMIT_MAX + 3; i += 1) {
      statuses.push((await sendChat(visitor, { message: `Burst ${i}` })).status);
    }

    const throttled = statuses.filter((status) => status === 429);
    expect(throttled.length).toBeGreaterThan(0);
    // The early requests were served, so this is throttling and not an outage.
    expect(statuses[0]).not.toBe(429);
  });

  it('a throttled request costs no allowance and writes no message', async () => {
    rateLimitTestControls.enforceInTests = true;

    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'First' })).status).toBe(200);
    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;

    let throttledAt = -1;
    for (let i = 0; i < env.GUEST_CHAT_RATE_LIMIT_MAX + 3; i += 1) {
      const response = await sendChat(visitor, { conversationId, message: `Burst ${i}` });
      if (response.status === 429) {
        throttledAt = i;
        break;
      }
    }
    expect(throttledAt).toBeGreaterThanOrEqual(0);

    const session = await guestSessionOf(visitor);
    const messages = await prisma.message.count({ where: { conversationId } });

    // Every accepted turn wrote two rows and spent one message; the rejected
    // ones did neither.
    expect(messages).toBe(session!.messageCount * 2);
  });

  it('throttles guest migration attempts', async () => {
    rateLimitTestControls.enforceInTests = true;

    const user = await registerUser();
    const visitor = await createVisitor();
    await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    const statuses: number[] = [];
    for (let i = 0; i < env.GUEST_SESSION_RATE_LIMIT_MAX + 3; i += 1) {
      const response = await visitor.agent
        .post('/api/guest/migrate')
        .set('X-CSRF-Token', visitor.csrfToken)
        .send({ confirm: true });
      statuses.push(response.status);
    }

    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
  });

  it('leaves signed-in users on their own, larger budget', async () => {
    rateLimitTestControls.enforceInTests = true;

    const user = await registerUser();
    const statuses: number[] = [];
    for (let i = 0; i < env.GUEST_CHAT_RATE_LIMIT_MAX + 3; i += 1) {
      statuses.push((await sendChat(user.client, { message: `Burst ${i}` })).status);
    }

    // The guest budget must not apply to account holders.
    expect(statuses.every((status) => status === 200)).toBe(true);
  });
});

describe('guest streaming parity', () => {
  it('re-attaches to a live guest run and replays it from the beginning', async () => {
    const original = devProviderPacing.chunkDelayMs;
    devProviderPacing.chunkDelayMs = 20;

    try {
      const visitor = await createVisitor();
      // Establish the session first: the guest cookie is delivered on the
      // response, so a request issued *while* the first one is still open
      // would not carry it yet.
      devProviderPacing.chunkDelayMs = 0;
      expect((await sendChat(visitor, { message: 'Establish session' })).status).toBe(200);
      devProviderPacing.chunkDelayMs = 20;

      // In flight, not awaited: the re-attach has to land mid-stream.
      const pending = sendChat(visitor, { message: 'Explain MVCC at length.' }).then((r) => r);

      let runId = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !runId) {
        const message = await prisma.message.findFirst({
          where: { role: 'ASSISTANT', status: { in: ['PENDING', 'STREAMING'] } },
          orderBy: { createdAt: 'desc' },
        });
        const run = message ? getRunByMessage(message.id) : undefined;
        if (run && !run.finished) runId = run.id;
        else await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(runId).toBeTruthy();

      const reattached = await visitor.agent.get(`/api/chat/runs/${runId}/stream`).expect(200);
      const replayed = parseSse(reattached.text)
        .filter((event) => event.event === 'delta')
        .map((event) => (event.data as { text: string }).text)
        .join('');

      const first = await pending;
      const streamed = parseSse(first.text)
        .filter((event) => event.event === 'delta')
        .map((event) => (event.data as { text: string }).text)
        .join('');

      // Guests get the same recovery behaviour as account holders, not a
      // weaker one: the whole answer, from the start.
      expect(replayed).toBe(streamed);
      expect(parseSse(reattached.text).find((e) => e.event === 'done')).toBeDefined();
    } finally {
      devProviderPacing.chunkDelayMs = original;
    }
  });

  it('lets a guest stop generation and keeps the partial answer', async () => {
    const original = devProviderPacing.chunkDelayMs;
    devProviderPacing.chunkDelayMs = 20;

    try {
      const visitor = await createVisitor();
      devProviderPacing.chunkDelayMs = 0;
      expect((await sendChat(visitor, { message: 'Establish session' })).status).toBe(200);
      devProviderPacing.chunkDelayMs = 20;

      const pending = sendChat(visitor, { message: 'A long explanation please.' }).then((r) => r);

      let runId = '';
      let messageId = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !runId) {
        const message = await prisma.message.findFirst({
          where: { role: 'ASSISTANT', status: { in: ['PENDING', 'STREAMING'] } },
          orderBy: { createdAt: 'desc' },
        });
        const run = message ? getRunByMessage(message.id) : undefined;
        if (run && message && !run.finished) {
          runId = run.id;
          messageId = message.id;
        } else {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }

      const cancelled = await visitor.agent
        .post(`/api/chat/runs/${runId}/cancel`)
        .set('X-CSRF-Token', visitor.csrfToken)
        .expect(200);
      expect(cancelled.body.data.cancelled).toBe(true);

      await pending;

      const stored = await prisma.message.findUniqueOrThrow({
        where: { id: messageId },
        include: { parts: true },
      });
      expect(stored.status).toBe('CANCELLED');

      // A stopped answer still counts: the provider did work and the visitor
      // got text they can read. Two here — the setup turn and the cancelled one.
      const session = await guestSessionOf(visitor);
      expect(session!.messageCount).toBe(2);
    } finally {
      devProviderPacing.chunkDelayMs = original;
    }
  });

  it('finishes and persists a guest answer even if the visitor disconnects', async () => {
    const original = devProviderPacing.chunkDelayMs;
    devProviderPacing.chunkDelayMs = 20;

    try {
      const visitor = await createVisitor();
      devProviderPacing.chunkDelayMs = 0;
      expect((await sendChat(visitor, { message: 'Establish session' })).status).toBe(200);
      devProviderPacing.chunkDelayMs = 20;

      const request = visitor.agent
        .post('/api/chat/stream')
        .set('X-CSRF-Token', visitor.csrfToken)
        .send({ message: 'Keep going without me.' });

      const pending = request.then((r) => r).catch(() => undefined);

      let messageId = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !messageId) {
        const message = await prisma.message.findFirst({
          where: { role: 'ASSISTANT', status: { in: ['PENDING', 'STREAMING'] } },
          orderBy: { createdAt: 'desc' },
        });
        const run = message ? getRunByMessage(message.id) : undefined;
        if (message && run && !run.finished) messageId = message.id;
        else await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(messageId).toBeTruthy();

      request.abort();
      await pending;

      const settleBy = Date.now() + 15_000;
      let status = '';
      while (Date.now() < settleBy) {
        const message = await prisma.message.findUniqueOrThrow({ where: { id: messageId } });
        status = message.status;
        if (status === 'COMPLETE') break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      expect(status).toBe('COMPLETE');
      const stored = await prisma.message.findUniqueOrThrow({
        where: { id: messageId },
        include: { parts: true },
      });
      expect(stored.parts.map((p) => p.text).join('').length).toBeGreaterThan(50);
    } finally {
      devProviderPacing.chunkDelayMs = original;
    }
  });
});
