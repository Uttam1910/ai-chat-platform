import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { registerUser, TEST_MODEL_ID, type TestUser } from '../helpers.js';

/**
 * Data ownership.
 *
 * This is the security property the whole application rests on: one user must
 * never reach another user's data through *any* route. Each case below is a
 * distinct code path, because it only takes one that forgot the owner filter.
 */

async function seedConversation(user: TestUser) {
  const created = await user.client.agent
    .post('/api/conversations')
    .set('X-CSRF-Token', user.client.csrfToken)
    .send({ title: 'Private notes', modelId: TEST_MODEL_ID })
    .expect(201);

  const conversationId: string = created.body.data.id;

  const message = await prisma.message.create({
    data: {
      conversationId,
      role: 'USER',
      status: 'COMPLETE',
      sequence: 1,
      parts: { create: [{ type: 'TEXT', position: 0, text: 'my private secret' }] },
    },
  });

  return { conversationId, messageId: message.id };
}

describe('cross-user isolation', () => {
  it('hides another user’s conversation from every read path', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();
    const { conversationId, messageId } = await seedConversation(owner);

    // Listing shows nothing.
    const list = await attacker.client.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(0);

    // Direct reads 404 — deliberately not 403, which would confirm the id.
    await attacker.client.agent.get(`/api/conversations/${conversationId}`).expect(404);
    await attacker.client.agent.get(`/api/conversations/${conversationId}/messages`).expect(404);
    await attacker.client.agent.get(`/api/conversations/${conversationId}/export`).expect(404);
    await attacker.client.agent.get(`/api/messages/${messageId}`).expect(404);
  });

  it('refuses every write against another user’s conversation', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();
    const { conversationId } = await seedConversation(owner);
    const csrf = attacker.client.csrfToken;

    await attacker.client.agent
      .patch(`/api/conversations/${conversationId}`)
      .set('X-CSRF-Token', csrf)
      .send({ title: 'pwned' })
      .expect(404);

    await attacker.client.agent
      .delete(`/api/conversations/${conversationId}`)
      .set('X-CSRF-Token', csrf)
      .expect(404);

    await attacker.client.agent
      .post(`/api/conversations/${conversationId}/clear`)
      .set('X-CSRF-Token', csrf)
      .expect(404);

    await attacker.client.agent
      .post(`/api/conversations/${conversationId}/duplicate`)
      .set('X-CSRF-Token', csrf)
      .expect(404);

    // The original is untouched.
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.title).toBe('Private notes');
    expect(conversation.deletedAt).toBeNull();
  });

  it('refuses to post into another user’s conversation', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();
    const { conversationId } = await seedConversation(owner);

    await attacker.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .send({ conversationId, message: 'inject' })
      .expect(404);

    expect(await prisma.message.count({ where: { conversationId } })).toBe(1);
  });

  it('refuses to regenerate, continue or edit another user’s message', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();
    const { conversationId } = await seedConversation(owner);

    const assistant = await prisma.message.create({
      data: { conversationId, role: 'ASSISTANT', status: 'COMPLETE', sequence: 2, modelId: TEST_MODEL_ID },
    });
    const userMessage = await prisma.message.findFirstOrThrow({
      where: { conversationId, role: 'USER' },
    });
    const csrf = attacker.client.csrfToken;

    await attacker.client.agent
      .post('/api/chat/regenerate')
      .set('X-CSRF-Token', csrf)
      .send({ messageId: assistant.id })
      .expect(404);

    await attacker.client.agent
      .post('/api/chat/continue')
      .set('X-CSRF-Token', csrf)
      .send({ messageId: assistant.id })
      .expect(404);

    await attacker.client.agent
      .post('/api/chat/edit')
      .set('X-CSRF-Token', csrf)
      .send({ messageId: userMessage.id, message: 'rewritten by an attacker' })
      .expect(404);

    await attacker.client.agent
      .delete(`/api/messages/${userMessage.id}`)
      .set('X-CSRF-Token', csrf)
      .expect(404);
  });

  it('never returns another user’s conversations from search', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();
    await seedConversation(owner);

    const ownerResults = await owner.client.agent.get('/api/search?q=private').expect(200);
    expect(ownerResults.body.data.length).toBeGreaterThan(0);

    const attackerResults = await attacker.client.agent.get('/api/search?q=private').expect(200);
    expect(attackerResults.body.data).toHaveLength(0);

    // Also search the message body, which is a separate query.
    const bodySearch = await attacker.client.agent.get('/api/search?q=secret').expect(200);
    expect(bodySearch.body.data).toHaveLength(0);
  });

  it('scopes usage and settings to the caller', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();

    await prisma.usageRecord.create({
      data: {
        userId: owner.id,
        providerId: 'dev',
        modelId: TEST_MODEL_ID,
        inputTokens: 100,
        outputTokens: 200,
        totalTokens: 300,
        tokensReported: true,
        durationMs: 500,
      },
    });

    const ownerUsage = await owner.client.agent.get('/api/usage?days=1').expect(200);
    expect(ownerUsage.body.data.totals.requests).toBe(1);

    const attackerUsage = await attacker.client.agent.get('/api/usage?days=1').expect(200);
    expect(attackerUsage.body.data.totals.requests).toBe(0);
  });

  it('refuses to read or delete another user’s file', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();

    const upload = await owner.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', owner.client.csrfToken)
      .attach('files', Buffer.from('confidential board minutes'), {
        filename: 'minutes.txt',
        contentType: 'text/plain',
      })
      .expect(201);

    const fileId: string = upload.body.data[0].id;

    await attacker.client.agent.get(`/api/files/${fileId}/content`).expect(404);
    await attacker.client.agent
      .delete(`/api/files/${fileId}`)
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .expect(404);

    const files = await attacker.client.agent.get('/api/files').expect(200);
    expect(files.body.data).toHaveLength(0);

    // Still readable by its owner.
    const content = await owner.client.agent.get(`/api/files/${fileId}/content`).expect(200);
    expect(content.text).toContain('confidential board minutes');
  });

  it('refuses to attach another user’s file to a message', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();

    const upload = await owner.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', owner.client.csrfToken)
      .attach('files', Buffer.from('owner data'), { filename: 'owned.txt', contentType: 'text/plain' })
      .expect(201);

    const response = await attacker.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .send({ message: 'read this', attachmentIds: [upload.body.data[0].id] })
      .expect(404);

    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('refuses to move a conversation into another user’s project', async () => {
    const owner = await registerUser();
    const attacker = await registerUser();

    const project = await owner.client.agent
      .post('/api/projects')
      .set('X-CSRF-Token', owner.client.csrfToken)
      .send({ name: 'Owner project' })
      .expect(201);

    const conversation = await attacker.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .send({})
      .expect(201);

    await attacker.client.agent
      .patch(`/api/conversations/${conversation.body.data.id}`)
      .set('X-CSRF-Token', attacker.client.csrfToken)
      .send({ projectId: project.body.data.id })
      .expect(404);
  });
});
