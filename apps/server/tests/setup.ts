import { beforeAll, afterAll, beforeEach } from 'vitest';

/**
 * Integration test harness.
 *
 * Tests run against a real Postgres database (`atlas_chat_test`) rather than a
 * mock. The point of these tests is that queries, constraints, cascades and
 * transactions behave — none of which a mocked Prisma client would prove.
 */

// Must be set before any module reads `env`.
process.env.NODE_ENV = 'test';

const { prisma } = await import('../src/lib/prisma.js');
const { syncModelCatalog } = await import('../src/ai/services/model-catalog.service.js');

beforeAll(async () => {
  await prisma.$connect();
  await syncModelCatalog();
});

beforeEach(async () => {
  // Truncate everything the tests write, in dependency order. `users` cascades
  // to conversations, messages, parts, attachments and usage, so deleting users
  // is enough — but being explicit keeps a failure easy to diagnose.
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      usage_records, document_chunks, attachments, message_parts, messages,
      conversations, projects, user_settings, password_reset_tokens, sessions, users
    RESTART IDENTITY CASCADE
  `);
});

afterAll(async () => {
  await prisma.$disconnect();
});
