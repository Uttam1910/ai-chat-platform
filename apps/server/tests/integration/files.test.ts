import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { registerUser, TEST_MODEL_ID, parseSse, collectText } from '../helpers.js';
import { retrievePassages } from '../../src/modules/files/retrieval.service.js';

const LONG_DOCUMENT = [
  '# Runbook',
  '',
  'The payments adapter pool is sized at forty connections.',
  '',
  'Incident 447 was caused by connection pool exhaustion after the retry policy changed.',
  '',
  'Deployments run every Tuesday and Thursday at 14:00 UTC.',
].join('\n');

describe('file uploads', () => {
  it('accepts a text file, extracts its content and chunks it', async () => {
    const user = await registerUser();

    const response = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from(LONG_DOCUMENT), {
        filename: 'runbook.md',
        contentType: 'text/markdown',
      })
      .expect(201);

    const attachment = response.body.data[0];
    expect(attachment.status).toBe('READY');
    expect(attachment.hasText).toBe(true);
    expect(attachment.mimeType).toBe('text/markdown');

    const chunks = await prisma.documentChunk.findMany({ where: { attachmentId: attachment.id } });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].content).toContain('Incident 447');

    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } });
    expect(stored.checksum).toMatch(/^[0-9a-f]{64}$/);
    // The stored key must not be derived from the user-supplied filename.
    expect(stored.storageKey).not.toContain('runbook');
  });

  it('rejects a file whose bytes do not match an allowed type', async () => {
    const user = await registerUser();

    // A Windows executable renamed to .txt and declared as text/plain.
    const executable = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00]);

    const response = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', executable, { filename: 'notes.txt', contentType: 'text/plain' })
      .expect(415);

    expect(response.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(await prisma.attachment.count()).toBe(0);
  });

  it('rejects an empty file', async () => {
    const user = await registerUser();
    await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from(''), { filename: 'empty.txt', contentType: 'text/plain' })
      .expect(400);
  });

  it('strips directory components from the stored display name', async () => {
    const user = await registerUser();
    const response = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from('safe content'), {
        filename: '../../../etc/passwd.txt',
        contentType: 'text/plain',
      })
      .expect(201);

    expect(response.body.data[0].filename).toBe('passwd.txt');
  });

  it('serves a download as an attachment with a locked-down policy', async () => {
    const user = await registerUser();
    const upload = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from('<script>alert(1)</script>'), {
        filename: 'payload.txt',
        contentType: 'text/plain',
      })
      .expect(201);

    const download = await user.client.agent
      .get(`/api/files/${upload.body.data[0].id}/content`)
      .expect(200);

    // Never `inline`: a stored file must not execute in the app's origin.
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('attaches a file to a message and removes it with the file', async () => {
    const user = await registerUser();
    const upload = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from(LONG_DOCUMENT), {
        filename: 'runbook.md',
        contentType: 'text/markdown',
      })
      .expect(201);

    const fileId: string = upload.body.data[0].id;

    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ message: 'What caused incident 447?', attachmentIds: [fileId], modelId: TEST_MODEL_ID })
      .expect(200);

    const events = parseSse(response.text);
    const start = events.find((entry) => entry.event === 'start')!.data as {
      conversation: { id: string };
      userMessage: { attachments: { id: string }[] };
    };

    expect(start.userMessage.attachments.map((file) => file.id)).toContain(fileId);

    const bound = await prisma.attachment.findUniqueOrThrow({ where: { id: fileId } });
    expect(bound.conversationId).toBe(start.conversation.id);
    expect(bound.messageId).not.toBeNull();

    // Deleting the file cascades to its chunks.
    await user.client.agent
      .delete(`/api/files/${fileId}`)
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(204);

    expect(await prisma.documentChunk.count({ where: { attachmentId: fileId } })).toBe(0);
  });

  it('reports upload limits so the client does not hard-code them', async () => {
    const user = await registerUser();
    const response = await user.client.agent.get('/api/files/capabilities').expect(200);

    expect(response.body.data.maxBytes).toBeGreaterThan(0);
    expect(response.body.data.types.length).toBeGreaterThan(0);
    expect(response.body.data.types.map((t: { mimeType: string }) => t.mimeType)).toContain(
      'application/pdf',
    );
  });
});

describe('retrieval', () => {
  it('retrieves the relevant passage from an attached document', async () => {
    const user = await registerUser();

    const conversation = await user.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ modelId: TEST_MODEL_ID })
      .expect(201);

    const conversationId: string = conversation.body.data.id;

    await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .field('conversationId', conversationId)
      .attach('files', Buffer.from(LONG_DOCUMENT), {
        filename: 'runbook.md',
        contentType: 'text/markdown',
      })
      .expect(201);

    // No embedding provider is configured in tests, so this proves the
    // Postgres full-text fallback works rather than silently returning nothing.
    const passages = await retrievePassages({
      conversationId,
      query: 'connection pool exhaustion',
    });

    expect(passages.length).toBeGreaterThan(0);
    expect(passages[0].content).toContain('Incident 447');
    expect(passages[0].source).toBe('runbook.md');
  });

  it('returns nothing when the conversation has no documents', async () => {
    const user = await registerUser();
    const conversation = await user.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ modelId: TEST_MODEL_ID })
      .expect(201);

    const passages = await retrievePassages({
      conversationId: conversation.body.data.id,
      query: 'anything at all',
    });
    expect(passages).toHaveLength(0);
  });

  it('puts retrieved context into the prompt', async () => {
    const user = await registerUser();
    const upload = await user.client.agent
      .post('/api/files')
      .set('X-CSRF-Token', user.client.csrfToken)
      .attach('files', Buffer.from(LONG_DOCUMENT), {
        filename: 'runbook.md',
        contentType: 'text/markdown',
      })
      .expect(201);

    const response = await user.client.agent
      .post('/api/chat/stream')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({
        message: 'What caused incident 447?',
        attachmentIds: [upload.body.data[0].id],
        modelId: TEST_MODEL_ID,
      })
      .expect(200);

    // The development provider reports whether a system prompt was supplied.
    expect(collectText(parseSse(response.text))).toMatch(/System prompt \| present/);
  });
});
