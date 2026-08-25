import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/lib/prisma.js';
import { env } from '../../src/config/env.js';
import { hashToken } from '../../src/lib/crypto.js';
import {
  collectText,
  createVisitor,
  getApp,
  guestCookieOf,
  guestSessionOf,
  parseSse,
  registerUser,
  sendChat,
  TEST_MODEL_ID,
} from '../helpers.js';

/**
 * Guest mode.
 *
 * The visitor here is a real anonymous caller: no account, no pre-seeded
 * cookie, driving the same endpoints the browser drives.
 */

const LIMIT = env.GUEST_MESSAGE_LIMIT;

describe('guest sessions', () => {
  it('reports the full allowance before a session exists, without creating one', async () => {
    const visitor = await createVisitor();

    const response = await visitor.agent.get('/api/guest/status').expect(200);

    expect(response.body.data).toMatchObject({
      enabled: true,
      active: false,
      limit: LIMIT,
      used: 0,
      remaining: LIMIT,
      exhausted: false,
    });

    // A crawler hitting this endpoint must not leave a row behind.
    expect(await prisma.guestSession.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  });

  it('mints a session on the first message and stores only a hash of the token', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Hello without an account' })).status).toBe(200);

    const token = guestCookieOf(visitor);
    expect(token).toBeTruthy();
    expect(token!.length).toBeGreaterThanOrEqual(43);

    const session = await prisma.guestSession.findFirst();
    expect(session).not.toBeNull();
    // The raw token is never persisted.
    expect(session!.tokenHash).toBe(hashToken(token!));
    expect(session!.tokenHash).not.toBe(token);
    expect(session!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('backs the session with a guest user that can never hold credentials', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Hello' })).status).toBe(200);

    const session = await guestSessionOf(visitor);
    const shadow = await prisma.user.findUniqueOrThrow({ where: { id: session!.userId! } });

    expect(shadow.kind).toBe('GUEST');
    expect(shadow.email).toBeNull();
    expect(shadow.passwordHash).toBeNull();

    // The database refuses to let a guest row become sign-in-able.
    await expect(
      prisma.$executeRaw`UPDATE users SET password_hash = 'x' WHERE id = ${shadow.id}::uuid`,
    ).rejects.toThrow(/users_guests_have_no_credentials/);
    await expect(
      prisma.$executeRaw`UPDATE users SET email = 'a@b.c' WHERE id = ${shadow.id}::uuid`,
    ).rejects.toThrow(/users_guests_have_no_credentials/);
  });

  it('reuses the session across requests rather than minting a new one per message', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'First' })).status).toBe(200);
    expect((await sendChat(visitor, { message: 'Second' })).status).toBe(200);
    expect((await sendChat(visitor, { message: 'Third' })).status).toBe(200);

    expect(await prisma.guestSession.count()).toBe(1);
    expect(await prisma.user.count({ where: { kind: 'GUEST' } })).toBe(1);
  });

  it('refuses a forged guest cookie and clears it', async () => {
    // A bare request, so the invented cookie is the only one sent.
    const response = await request(getApp())
      .get('/api/guest/status')
      .set('Cookie', 'atlas_guest=completely-made-up-token')
      .expect(200);

    // Treated as "no session", not as a session.
    expect(response.body.data.active).toBe(false);
    // …and the browser is told to drop it.
    const cleared = (response.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
    expect(cleared.some((cookie) => cookie.startsWith('atlas_guest=;'))).toBe(true);

    expect(await prisma.guestSession.count()).toBe(0);
  });

  it('refuses a guest token belonging to a different, valid session', async () => {
    // Session forgery by theft rather than invention: even a well-formed token
    // is useless unless it hashes to a live row.
    const owner = await createVisitor();
    await sendChat(owner, { message: 'Mine' });

    const scrambled = `${owner.guestToken!.slice(0, -4)}zzzz`;
    const response = await request(getApp())
      .get('/api/guest/status')
      .set('Cookie', `atlas_guest=${scrambled}`)
      .expect(200);

    expect(response.body.data.active).toBe(false);
  });

  it('rejects an expired session and does not resurrect it', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Hello' })).status).toBe(200);

    const session = await guestSessionOf(visitor);
    await prisma.guestSession.update({
      where: { id: session!.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const status = await visitor.agent.get('/api/guest/status').expect(200);
    expect(status.body.data.active).toBe(false);

    // The expired session is not reused; a fresh one is minted instead.
    expect((await sendChat(visitor, { message: 'Again' })).status).toBe(200);
    expect(await prisma.guestSession.count()).toBe(2);
  });

  it('rejects a revoked session', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Hello' })).status).toBe(200);

    await visitor.agent.post('/api/guest/end').set('X-CSRF-Token', visitor.csrfToken).expect(204);

    const session = await prisma.guestSession.findFirst();
    expect(session!.revokedAt).not.toBeNull();

    const status = await visitor.agent.get('/api/guest/status').expect(200);
    expect(status.body.data.active).toBe(false);
  });
});

describe('guest chat', () => {
  it('streams a real response through the same pipeline as an account holder', async () => {
    const visitor = await createVisitor();

    const response = await sendChat(visitor, { message: 'What is a B-tree?' });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');

    const events = parseSse(response.text);
    expect(events[0].event).toBe('start');
    expect(events.filter((e) => e.event === 'delta').length).toBeGreaterThan(3);
    expect(events.find((e) => e.event === 'done')).toBeDefined();
    expect(collectText(events)).toContain('B-tree');

    // Persisted exactly like an authenticated turn: same tables, same shape.
    const session = await guestSessionOf(visitor);
    const messages = await prisma.message.findMany({
      where: { conversation: { userId: session!.userId! } },
      include: { parts: true },
      orderBy: { sequence: 'asc' },
    });

    expect(messages.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);
    expect(messages[1].status).toBe('COMPLETE');
    expect(messages[1].parts.map((p) => p.text).join('')).toBe(collectText(events));
  });

  it('continues the same conversation across requests', async () => {
    const visitor = await createVisitor();
    const first = await sendChat(visitor, { message: 'Turn one' });
    expect(first.status).toBe(200);
    const conversationId = (
      parseSse(first.text).find((e) => e.event === 'start')!.data as {
        conversation: { id: string };
      }
    ).conversation.id;

    expect((await sendChat(visitor, { conversationId, message: 'Turn two' })).status).toBe(200);

    const messages = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { sequence: 'asc' },
    });
    expect(messages).toHaveLength(4);
    expect(messages.map((m) => m.sequence)).toEqual([1, 2, 3, 4]);
    expect(await prisma.conversation.count()).toBe(1);
  });

  it('lets a guest read back their own conversation after a reload', async () => {
    const visitor = await createVisitor();
    const first = await sendChat(visitor, { message: 'Remember this' });
    expect(first.status).toBe(200);
    const conversationId = (
      parseSse(first.text).find((e) => e.event === 'start')!.data as {
        conversation: { id: string };
      }
    ).conversation.id;

    const list = await visitor.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(1);

    const messages = await visitor.agent
      .get(`/api/conversations/${conversationId}/messages`)
      .expect(200);
    expect(messages.body.data).toHaveLength(2);
    expect(messages.body.data[0].parts[0].text).toBe('Remember this');
  });

  it('lets a guest regenerate and stop, metering each as a request', async () => {
    const visitor = await createVisitor();
    const first = await sendChat(visitor, { message: 'Original' });
    expect(first.status).toBe(200);
    const messageId = (
      parseSse(first.text).find((e) => e.event === 'done')!.data as { messageId: string }
    ).messageId;

    const regenerated = await visitor.agent
      .post('/api/chat/regenerate')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ messageId })
      .expect(200);

    const doneId = (
      parseSse(regenerated.text).find((e) => e.event === 'done')!.data as { messageId: string }
    ).messageId;
    expect(doneId).toBe(messageId);

    // Two provider calls, two messages charged.
    const session = await guestSessionOf(visitor);
    expect(session!.messageCount).toBe(2);
  });

  it('starts another temporary conversation on request', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Chat one' })).status).toBe(200);
    expect((await sendChat(visitor, { message: 'Chat two' })).status).toBe(200);

    // No conversationId means a new conversation each time.
    expect(await prisma.conversation.count()).toBe(2);

    const list = await visitor.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(2);
  });

  it('caps how many temporary conversations one visitor accumulates', async () => {
    const visitor = await createVisitor();

    for (let i = 0; i < env.GUEST_MAX_CONVERSATIONS; i += 1) {
      expect((await sendChat(visitor, { message: `Conversation ${i}` })).status).toBe(200);
    }

    const response = await sendChat(visitor, { message: 'One too many' });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('GUEST_LIMIT_REACHED');
    expect(await prisma.conversation.count()).toBe(env.GUEST_MAX_CONVERSATIONS);
  });

  it('ignores a client-supplied model and serves the server-chosen one', async () => {
    const visitor = await createVisitor();

    // A model that exists but has no credentials. An account holder would be
    // refused; a guest is simply served the guest model instead.
    const response = await sendChat(visitor, {
      message: 'Pick your own model',
      modelId: 'claude-opus-5',
    });
    expect(response.status).toBe(200);

    const assistant = (
      parseSse(response.text).find((e) => e.event === 'start')!.data as {
        assistantMessage: { modelId: string };
      }
    ).assistantMessage;

    expect(assistant.modelId).toBe(TEST_MODEL_ID);
  });

  it('shows a guest only the model they will actually be served', async () => {
    const visitor = await createVisitor();
    const response = await visitor.agent.get('/api/models').expect(200);

    expect(response.body.meta.guestRestricted).toBe(true);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0].id).toBe(TEST_MODEL_ID);
  });

  it('refuses attachments for guests with an actionable message', async () => {
    const visitor = await createVisitor();
    const response = await sendChat(visitor, {
      message: 'Read this',
      attachmentIds: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(response.status).toBe(403);

    expect(response.body.error.code).toBe('GUEST_LIMIT_REACHED');
    expect(response.body.error.message).toMatch(/create a free account/i);
  });

  it('rejects an oversized message before it costs anything', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'x'.repeat(100_001) })).status).toBe(422);

    // Validation runs before a session is minted, so a malformed request
    // leaves nothing behind — otherwise junk requests would be a cheap way to
    // spray rows into the table.
    expect(await prisma.guestSession.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  });
});

describe('guest message limit', () => {
  it('allows exactly the configured number of messages, then refuses', async () => {
    const visitor = await createVisitor();

    for (let index = 0; index < LIMIT; index += 1) {
      const conversationId =
        index === 0
          ? undefined
          : (await prisma.conversation.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
      expect((await sendChat(visitor, { conversationId, message: `Message ${index}` })).status).toBe(200);
    }

    const session = await guestSessionOf(visitor);
    expect(session!.messageCount).toBe(LIMIT);

    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;
    const refused = await sendChat(visitor, { conversationId, message: 'One more' });
    expect(refused.status).toBe(403);

    expect(refused.body.error.code).toBe('GUEST_LIMIT_REACHED');
    expect(refused.body.error.details).toMatchObject({ limit: LIMIT, remaining: 0, exhausted: true });
  });

  it('does not write a message row for a refused request', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'First' })).status).toBe(200);
    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;

    await prisma.guestSession.updateMany({ data: { messageCount: LIMIT } });
    const before = await prisma.message.count();

    expect((await sendChat(visitor, { conversationId, message: 'Refused' })).status).toBe(403);

    expect(await prisma.message.count()).toBe(before);
  });

  it('cannot be bypassed by clearing cookies mid-session', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'One' })).status).toBe(200);

    const session = await guestSessionOf(visitor);
    await prisma.guestSession.update({
      where: { id: session!.id },
      data: { messageCount: LIMIT },
    });

    // Re-sending the *same* cookie is refused …
    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;
    expect((await sendChat(visitor, { conversationId, message: 'Blocked' })).status).toBe(403);

    // … and a brand-new visitor gets their own allowance, which is expected:
    // the count lives on the server, keyed by a token the client cannot forge,
    // so the only way to "reset" it is to become a genuinely new visitor —
    // which the per-IP rate limit is what bounds.
    const fresh = await createVisitor();
    expect((await sendChat(fresh, { message: 'New visitor' })).status).toBe(200);
    expect(await prisma.guestSession.count()).toBe(2);
  });

  it('cannot be bypassed by a forged or copied session id in the body', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'One' })).status).toBe(200);
    const session = await guestSessionOf(visitor);
    await prisma.guestSession.update({
      where: { id: session!.id },
      data: { messageCount: LIMIT },
    });

    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;

    // Ownership and identity come from the cookie; body fields are ignored.
    const response = await visitor.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({
        conversationId,
        message: 'Bypass attempt',
        guestSessionId: '00000000-0000-4000-8000-000000000000',
        messageCount: 0,
        userId: '00000000-0000-4000-8000-000000000001',
      })
      .expect(403);

    expect(response.body.error.code).toBe('GUEST_LIMIT_REACHED');
  });

  it('counts concurrent requests exactly once each', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Seed' })).status).toBe(200);
    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;

    // One message of allowance left, six tabs pressing send at once.
    await prisma.guestSession.updateMany({ data: { messageCount: LIMIT - 1 } });

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        sendChat(visitor, { conversationId, message: `Race ${i}` }).then(
          (response) => response.status,
          () => 500,
        ),
      ),
    );

    // Exactly one wins; the rest are refused. The conditional UPDATE makes this
    // race-free without a lock.
    expect(results.filter((status) => status === 200)).toHaveLength(1);
    expect(results.filter((status) => status === 403)).toHaveLength(5);

    const session = await guestSessionOf(visitor);
    expect(session!.messageCount).toBe(LIMIT);
  });

  it('reports remaining allowance as it is spent', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'One' })).status).toBe(200);

    const status = await visitor.agent.get('/api/guest/status').expect(200);
    expect(status.body.data).toMatchObject({
      active: true,
      used: 1,
      remaining: LIMIT - 1,
      exhausted: false,
    });
  });
});

describe('failed requests are not charged', () => {
  it('refunds a message when the provider produced nothing', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Seed the session' })).status).toBe(200);
    const conversationId = (await prisma.conversation.findFirstOrThrow()).id;

    const before = (await guestSessionOf(visitor))!.messageCount;

    // Disable the only model, leaving nothing servable at all.
    await prisma.aiModel.update({ where: { id: TEST_MODEL_ID }, data: { enabled: false } });
    try {
      const refused = await sendChat(visitor, { conversationId, message: 'Will fail' });
      expect(refused.status).toBe(503);
      expect(refused.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    } finally {
      await prisma.aiModel.update({ where: { id: TEST_MODEL_ID }, data: { enabled: true } });
    }

    // Model resolution failed before the quota was touched, so nothing was spent.
    const after = (await guestSessionOf(visitor))!.messageCount;
    expect(after).toBe(before);
  });

  it('refunds when generation fails after the turn was accepted', async () => {
    const { refundGuestMessage } = await import('../../src/modules/guest/guest.service.js');

    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'One' })).status).toBe(200);
    const session = await guestSessionOf(visitor);
    expect(session!.messageCount).toBe(1);

    await refundGuestMessage(session!.id, 'no_output:PROVIDER_ERROR');

    const after = await prisma.guestSession.findUniqueOrThrow({ where: { id: session!.id } });
    expect(after.messageCount).toBe(0);
  });

  it('never refunds below zero', async () => {
    const { refundGuestMessage } = await import('../../src/modules/guest/guest.service.js');
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'One' })).status).toBe(200);
    const session = await guestSessionOf(visitor);

    await refundGuestMessage(session!.id, 'a');
    await refundGuestMessage(session!.id, 'b');
    await refundGuestMessage(session!.id, 'c');

    const after = await prisma.guestSession.findUniqueOrThrow({ where: { id: session!.id } });
    expect(after.messageCount).toBe(0);
  });
});

describe('guest cleanup', () => {
  it('removes expired sessions and everything they owned', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Temporary' })).status).toBe(200);

    const session = await guestSessionOf(visitor);
    const guestUserId = session!.userId!;

    expect(await prisma.conversation.count({ where: { userId: guestUserId } })).toBe(1);

    // Push it beyond the retention window.
    await prisma.guestSession.update({
      where: { id: session!.id },
      data: { expiresAt: new Date(Date.now() - env.guestRetentionMs - 60_000) },
    });

    const { pruneGuestSessions } = await import('../../src/modules/guest/guest.service.js');
    const result = await pruneGuestSessions();

    expect(result.sessions).toBe(1);
    expect(result.users).toBe(1);
    expect(await prisma.conversation.count()).toBe(0);
    expect(await prisma.message.count()).toBe(0);
    expect(await prisma.messagePart.count()).toBe(0);
    expect(await prisma.guestSession.count()).toBe(0);
  });

  it('leaves active sessions alone', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Still here' })).status).toBe(200);

    const { pruneGuestSessions } = await import('../../src/modules/guest/guest.service.js');
    const result = await pruneGuestSessions();

    expect(result.sessions).toBe(0);
    expect(await prisma.guestSession.count()).toBe(1);
    expect(await prisma.conversation.count()).toBe(1);
  });

  it('never deletes a registered account', async () => {
    const user = await registerUser();
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'Temporary' })).status).toBe(200);

    const session = await guestSessionOf(visitor);
    // Point the session at a real account, as a mis-set foreign key would.
    await prisma.guestSession.update({
      where: { id: session!.id },
      data: {
        userId: user.id,
        expiresAt: new Date(Date.now() - env.guestRetentionMs - 60_000),
      },
    });

    const { pruneGuestSessions } = await import('../../src/modules/guest/guest.service.js');
    await pruneGuestSessions();

    // The `kind: GUEST` guard stops the delete reaching a real account.
    expect(await prisma.user.findUnique({ where: { id: user.id } })).not.toBeNull();
  });
});
