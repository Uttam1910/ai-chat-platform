import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { collectText, parseSse, registerUser, TEST_MODEL_ID } from '../helpers.js';

/**
 * The chat pipeline.
 *
 * These run against the offline development provider, so they exercise the real
 * streaming path — SSE framing, incremental persistence, usage accounting,
 * ordering, error handling — without depending on a vendor being reachable or
 * on anyone's API budget.
 */

async function send(
  user: Awaited<ReturnType<typeof registerUser>>,
  body: Record<string, unknown>,
) {
  const response = await user.client.agent
    .post('/api/chat/stream')
    .set('X-CSRF-Token', user.client.csrfToken)
    .send({ modelId: TEST_MODEL_ID, ...body })
    .expect(200);

  return parseSse(response.text);
}

describe('streaming chat', () => {
  it('creates a conversation, streams a reply and persists it', async () => {
    const user = await registerUser();
    const events = await send(user, { message: 'What is a covering index?' });

    const start = events.find((entry) => entry.event === 'start')!;
    const done = events.find((entry) => entry.event === 'done')!;
    const usage = events.find((entry) => entry.event === 'usage')!;

    expect(start).toBeDefined();
    expect(done).toBeDefined();
    expect(events.filter((entry) => entry.event === 'delta').length).toBeGreaterThan(3);

    const streamed = collectText(events);
    expect(streamed).toContain('covering index');

    const conversationId = (start.data as { conversation: { id: string } }).conversation.id;
    const messageId = (done.data as { messageId: string }).messageId;

    // The database, not the stream, is the source of truth.
    const stored = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { parts: true },
    });
    expect(stored.status).toBe('COMPLETE');
    expect(stored.finishReason).toBe('stop');
    expect(stored.parts.map((part) => part.text).join('')).toBe(streamed);
    expect(stored.latencyMs).toBeGreaterThanOrEqual(0);

    // Both turns exist, in order.
    const messages = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { sequence: 'asc' },
    });
    expect(messages.map((message) => message.role)).toEqual(['USER', 'ASSISTANT']);
    expect(messages[0].sequence).toBe(1);
    expect(messages[1].sequence).toBe(2);

    // Usage is recorded with real numbers from the provider.
    const usageData = usage.data as { reported: boolean; outputTokens: number };
    expect(usageData.reported).toBe(true);

    const record = await prisma.usageRecord.findFirstOrThrow({
      where: { messageId, operation: 'chat.completion' },
    });
    expect(record.tokensReported).toBe(true);
    expect(record.outputTokens).toBe(usageData.outputTokens);
    expect(record.status).toBe('SUCCESS');
  });

  it('continues an existing conversation rather than creating a new one', async () => {
    const user = await registerUser();
    const first = await send(user, { message: 'First question' });
    const conversationId = (first.find((e) => e.event === 'start')!.data as { conversation: { id: string } })
      .conversation.id;

    await send(user, { conversationId, message: 'Follow-up question' });

    expect(await prisma.conversation.count({ where: { userId: user.id } })).toBe(1);

    const messages = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { sequence: 'asc' },
    });
    expect(messages).toHaveLength(4);
    expect(messages.map((m) => m.sequence)).toEqual([1, 2, 3, 4]);

    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.messageCount).toBe(4);
  });

  it('generates a title from the first exchange, then leaves it alone', async () => {
    const user = await registerUser();
    const events = await send(user, { message: 'How does write-ahead logging work?' });

    const title = events.find((entry) => entry.event === 'title');
    expect(title).toBeDefined();

    const conversationId = (events.find((e) => e.event === 'start')!.data as { conversation: { id: string } })
      .conversation.id;
    const afterFirst = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(afterFirst.title).not.toBe('New chat');

    // A second message must not re-title the conversation.
    const second = await send(user, { conversationId, message: 'Something completely different' });
    expect(second.find((entry) => entry.event === 'title')).toBeUndefined();

    const afterSecond = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(afterSecond.title).toBe(afterFirst.title);
  });

  it('does not overwrite a title the user set', async () => {
    const user = await registerUser();
    const created = await user.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ title: 'My chosen title', modelId: TEST_MODEL_ID })
      .expect(201);

    await send(user, { conversationId: created.body.data.id, message: 'Anything at all' });

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: created.body.data.id },
    });
    expect(conversation.title).toBe('My chosen title');
    expect(conversation.titleIsCustom).toBe(true);
  });

  it('regenerates in place, reusing the same message row', async () => {
    const user = await registerUser();
    const first = await send(user, { message: 'Original question' });
    const messageId = (first.find((e) => e.event === 'done')!.data as { messageId: string }).messageId;

    const before = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { parts: true },
    });

    const response = await user.client.agent
      .post('/api/chat/regenerate')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ messageId })
      .expect(200);

    const events = parseSse(response.text);
    const regeneratedId = (events.find((e) => e.event === 'done')!.data as { messageId: string }).messageId;
    expect(regeneratedId).toBe(messageId);

    const after = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { parts: true },
    });
    expect(after.sequence).toBe(before.sequence);
    expect(after.status).toBe('COMPLETE');

    // No duplicate turn was appended.
    expect(await prisma.message.count({ where: { conversationId: before.conversationId } })).toBe(2);
  });

  it('edits a user message and discards everything after it', async () => {
    const user = await registerUser();
    const first = await send(user, { message: 'Question one' });
    const conversationId = (first.find((e) => e.event === 'start')!.data as { conversation: { id: string } })
      .conversation.id;
    await send(user, { conversationId, message: 'Question two' });

    expect(await prisma.message.count({ where: { conversationId } })).toBe(4);

    const firstUser = await prisma.message.findFirstOrThrow({
      where: { conversationId, role: 'USER' },
      orderBy: { sequence: 'asc' },
    });

    await user.client.agent
      .post('/api/chat/edit')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ messageId: firstUser.id, message: 'Question one, rewritten' })
      .expect(200);

    const messages = await prisma.message.findMany({
      where: { conversationId },
      include: { parts: true },
      orderBy: { sequence: 'asc' },
    });

    // Only the edited turn and its fresh reply remain.
    expect(messages).toHaveLength(2);
    expect(messages[0].id).toBe(firstUser.id);
    expect(messages[0].editedAt).not.toBeNull();
    expect(messages[0].parts.map((p) => p.text).join('')).toBe('Question one, rewritten');
    expect(messages[1].role).toBe('ASSISTANT');

    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.messageCount).toBe(2);
  });

  it('appends a new turn when continuing a response', async () => {
    const user = await registerUser();
    const first = await send(user, { message: 'Start something long' });
    const messageId = (first.find((e) => e.event === 'done')!.data as { messageId: string }).messageId;

    const response = await user.client.agent
      .post('/api/chat/continue')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ messageId })
      .expect(200);

    const events = parseSse(response.text);
    const continuedId = (events.find((e) => e.event === 'done')!.data as { messageId: string }).messageId;
    expect(continuedId).not.toBe(messageId);

    const message = await prisma.message.findUniqueOrThrow({ where: { id: continuedId } });
    expect(message.parentId).toBe(messageId);
    expect(message.role).toBe('ASSISTANT');
  });

  it('sends the whole prior conversation as context', async () => {
    const user = await registerUser();
    const first = await send(user, { message: 'Turn one' });
    const conversationId = (first.find((e) => e.event === 'start')!.data as { conversation: { id: string } })
      .conversation.id;

    await send(user, { conversationId, message: 'Turn two' });
    const third = await send(user, { conversationId, message: 'Turn three' });

    // The development provider reports how many messages it received.
    const text = collectText(third);
    expect(text).toMatch(/Messages in context \| 5/);
  });
});

describe('model validation', () => {
  it('rejects a model id that does not exist', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'hello', modelId: 'gpt-9-omniscient' })
      .expect(400);

    expect(response.body.error.code).toBe('MODEL_UNAVAILABLE');
    expect(await prisma.message.count()).toBe(0);
  });

  it('rejects a real model whose provider has no credentials', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'hello', modelId: 'claude-opus-5' })
      .expect(400);

    expect(response.body.error.code).toBe('MODEL_UNAVAILABLE');
  });

  it('rejects a model an administrator has disabled', async () => {
    const user = await registerUser();
    await prisma.aiModel.update({ where: { id: TEST_MODEL_ID }, data: { enabled: false } });

    try {
      const response = await user.client.agent
        .post('/api/chat/stream')
        .set('X-CSRF-Token', user.client.csrfToken)
        .send({ message: 'hello', modelId: TEST_MODEL_ID })
        .expect(400);
      expect(response.body.error.code).toBe('MODEL_UNAVAILABLE');
    } finally {
      await prisma.aiModel.update({ where: { id: TEST_MODEL_ID }, data: { enabled: true } });
    }
  });

  it('reports availability and the reason for every model', async () => {
    const user = await registerUser();
    const response = await user.client.agent.get('/api/models').expect(200);

    const models = response.body.data as { id: string; available: boolean; unavailableReason?: string }[];
    const local = models.find((model) => model.id === TEST_MODEL_ID)!;
    expect(local.available).toBe(true);

    const unavailable = models.filter((model) => !model.available);
    expect(unavailable.length).toBeGreaterThan(0);
    for (const model of unavailable) expect(model.unavailableReason).toBeTruthy();

    // A model catalogue must never leak credentials.
    expect(JSON.stringify(models)).not.toMatch(/sk-|api[_-]?key/i);
  });
});

describe('input validation', () => {
  it('rejects an empty message with no attachments', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: '   ', modelId: TEST_MODEL_ID })
      .expect(400);

    expect(response.body.error.code).toBe('BAD_REQUEST');
  });

  it('rejects an over-long message', async () => {
    const user = await registerUser();
    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'x'.repeat(100_001), modelId: TEST_MODEL_ID })
      .expect(422);
  });

  it('rejects a malformed conversation id before touching the database', async () => {
    const user = await registerUser();
    await user.client.agent.get('/api/conversations/not-a-uuid').expect(422);
  });
});
