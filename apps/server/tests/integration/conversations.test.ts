import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { registerUser, TEST_MODEL_ID } from '../helpers.js';

async function makeConversation(
  user: Awaited<ReturnType<typeof registerUser>>,
  body: Record<string, unknown> = {},
) {
  const response = await user.client.agent
    .post('/api/conversations')
    .set('X-CSRF-Token', user.client.csrfToken)
    .send({ modelId: TEST_MODEL_ID, ...body })
    .expect(201);
  return response.body.data as { id: string; title: string; pinned: boolean; status: string };
}

describe('conversation management', () => {
  it('creates, renames, pins and archives', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user, { title: 'Draft plan' });
    const csrf = user.client.csrfToken;

    const renamed = await user.client.agent
      .patch(`/api/conversations/${conversation.id}`)
      .set('X-CSRF-Token', csrf)
      .send({ title: 'Q3 plan' })
      .expect(200);
    expect(renamed.body.data.title).toBe('Q3 plan');
    expect(renamed.body.data.titleIsCustom).toBe(true);

    await user.client.agent
      .patch(`/api/conversations/${conversation.id}`)
      .set('X-CSRF-Token', csrf)
      .send({ pinned: true })
      .expect(200);

    const pinnedList = await user.client.agent.get('/api/conversations?filter=pinned').expect(200);
    expect(pinnedList.body.data).toHaveLength(1);

    await user.client.agent
      .patch(`/api/conversations/${conversation.id}`)
      .set('X-CSRF-Token', csrf)
      .send({ archived: true })
      .expect(200);

    // Archived conversations leave the default list and appear in the archive.
    const active = await user.client.agent.get('/api/conversations').expect(200);
    expect(active.body.data).toHaveLength(0);

    const archived = await user.client.agent.get('/api/conversations?filter=archived').expect(200);
    expect(archived.body.data).toHaveLength(1);
  });

  it('rejects an empty title', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user);

    await user.client.agent
      .patch(`/api/conversations/${conversation.id}`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ title: '   ' })
      .expect(422);
  });

  it('soft-deletes and stops listing the conversation', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user);

    await user.client.agent
      .delete(`/api/conversations/${conversation.id}`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(204);

    const list = await user.client.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(0);
    await user.client.agent.get(`/api/conversations/${conversation.id}`).expect(404);

    // Retained for recovery and referential integrity, but marked deleted.
    const row = await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(row.deletedAt).not.toBeNull();
  });

  it('clears messages but keeps the conversation', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user, { title: 'Keep me' });

    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ conversationId: conversation.id, message: 'hello', modelId: TEST_MODEL_ID })
      .expect(200);

    expect(await prisma.message.count({ where: { conversationId: conversation.id } })).toBe(2);

    await user.client.agent
      .post(`/api/conversations/${conversation.id}/clear`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(204);

    expect(await prisma.message.count({ where: { conversationId: conversation.id } })).toBe(0);

    const row = await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(row.title).toBe('Keep me');
    expect(row.messageCount).toBe(0);
    expect(row.lastMessageAt).toBeNull();
  });

  it('duplicates a conversation with its history', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user, { title: 'Original' });

    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ conversationId: conversation.id, message: 'first', modelId: TEST_MODEL_ID })
      .expect(200);

    const copy = await user.client.agent
      .post(`/api/conversations/${conversation.id}/duplicate`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(201);

    expect(copy.body.data.id).not.toBe(conversation.id);
    expect(copy.body.data.title).toBe('Original (copy)');

    const [originalMessages, copiedMessages] = await Promise.all([
      prisma.message.findMany({ where: { conversationId: conversation.id }, include: { parts: true } }),
      prisma.message.findMany({ where: { conversationId: copy.body.data.id }, include: { parts: true } }),
    ]);

    expect(copiedMessages).toHaveLength(originalMessages.length);
    expect(copiedMessages.map((m) => m.parts.map((p) => p.text).join('')).sort()).toEqual(
      originalMessages.map((m) => m.parts.map((p) => p.text).join('')).sort(),
    );
    // The copy owns its own message rows.
    expect(copiedMessages.map((m) => m.id)).not.toEqual(
      expect.arrayContaining(originalMessages.map((m) => m.id)),
    );
  });

  it('cascades deletion of messages and parts when a user is removed', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user);

    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ conversationId: conversation.id, message: 'to be cascaded', modelId: TEST_MODEL_ID })
      .expect(200);

    expect(await prisma.messagePart.count()).toBeGreaterThan(0);

    await prisma.user.delete({ where: { id: user.id } });

    expect(await prisma.conversation.count()).toBe(0);
    expect(await prisma.message.count()).toBe(0);
    expect(await prisma.messagePart.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
  });

  it('exports as Markdown and JSON', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user, { title: 'Export me' });

    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ conversationId: conversation.id, message: 'exportable question', modelId: TEST_MODEL_ID })
      .expect(200);

    const markdown = await user.client.agent
      .get(`/api/conversations/${conversation.id}/export?format=markdown`)
      .expect(200);
    expect(markdown.headers['content-type']).toContain('text/markdown');
    expect(markdown.headers['content-disposition']).toContain('export-me');
    expect(markdown.text).toContain('# Export me');
    expect(markdown.text).toContain('exportable question');

    const json = await user.client.agent
      .get(`/api/conversations/${conversation.id}/export?format=json`)
      .expect(200);
    const parsed = JSON.parse(json.text);
    expect(parsed.title).toBe('Export me');
    expect(parsed.messages).toHaveLength(2);
  });

  it('paginates the conversation list', async () => {
    const user = await registerUser();
    for (let i = 0; i < 5; i += 1) await makeConversation(user, { title: `Chat ${i}` });

    const page = await user.client.agent.get('/api/conversations?limit=2').expect(200);
    expect(page.body.data).toHaveLength(2);
    expect(page.body.meta.pageInfo.hasMore).toBe(true);

    const next = await user.client.agent
      .get(`/api/conversations?limit=2&cursor=${page.body.meta.pageInfo.nextCursor}`)
      .expect(200);
    expect(next.body.data).toHaveLength(2);
    // Pages must not repeat rows.
    const firstIds = page.body.data.map((c: { id: string }) => c.id);
    const nextIds = next.body.data.map((c: { id: string }) => c.id);
    expect(firstIds.some((id: string) => nextIds.includes(id))).toBe(false);
  });
});

describe('search', () => {
  it('finds conversations by title and by message content', async () => {
    const user = await registerUser();
    const conversation = await makeConversation(user, { title: 'Kubernetes autoscaling' });

    await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({
        conversationId: conversation.id,
        message: 'How do I configure a horizontal pod autoscaler for a bursty workload?',
        modelId: TEST_MODEL_ID,
      })
      .expect(200);

    const byTitle = await user.client.agent.get('/api/search?q=kubernetes').expect(200);
    expect(byTitle.body.data[0].conversationId).toBe(conversation.id);

    const byBody = await user.client.agent.get('/api/search?q=bursty%20workload').expect(200);
    expect(byBody.body.data[0].conversationId).toBe(conversation.id);
    expect(byBody.body.data[0].snippet).toContain('<mark>');
  });

  it('matches a partial title via trigram similarity', async () => {
    const user = await registerUser();
    await makeConversation(user, { title: 'Provisioning the staging cluster' });

    const results = await user.client.agent.get('/api/search?q=provis').expect(200);
    expect(results.body.data.length).toBeGreaterThan(0);
  });

  it('tolerates punctuation and operators in the query', async () => {
    const user = await registerUser();
    await makeConversation(user, { title: 'Anything' });

    // `to_tsquery` would throw on these; `websearch_to_tsquery` must not.
    for (const query of ['a & b | c', '"unclosed', '!!!', 'a <-> b']) {
      await user.client.agent.get(`/api/search?q=${encodeURIComponent(query)}`).expect(200);
    }
  });

  it('returns nothing for a query shorter than two characters', async () => {
    const user = await registerUser();
    await makeConversation(user, { title: 'Anything' });

    const results = await user.client.agent.get('/api/search?q=a').expect(200);
    expect(results.body.data).toHaveLength(0);
  });
});
