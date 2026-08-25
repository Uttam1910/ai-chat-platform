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
const { abortAllRuns, activeRunCount } = await import('../src/modules/chat/run-registry.js');
const { rateLimitTestControls } = await import('../src/middleware/rate-limit.js');

/**
 * Generation deliberately outlives the request that started it, which is the
 * behaviour that makes a dropped connection recoverable in production — and a
 * nuisance in tests, where a run from the previous case would still be writing
 * rows while this one truncates the tables.
 *
 * So each test starts by stopping anything still generating and waiting for it
 * to settle, rather than truncating out from under it.
 */
async function settleRuns(timeoutMs = 3000): Promise<void> {
  abortAllRuns();
  const deadline = Date.now() + timeoutMs;
  while (activeRunCount() > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // A final tick so the last persistence write lands before the truncate.
  await new Promise((resolve) => setTimeout(resolve, 25));
}

beforeAll(async () => {
  await prisma.$connect();
  await syncModelCatalog();
});

beforeEach(async () => {
  await settleRuns();

  // Rate limiting is process-wide module state. Resetting it here means no test
  // file can leak an enabled limiter — or a spent budget — into another, which
  // is the kind of coupling that produces a failure nobody can reproduce.
  rateLimitTestControls.enforceInTests = false;
  rateLimitTestControls.reset();

  // Truncate everything the tests write, in dependency order. `users` cascades
  // to conversations, messages, parts, attachments and usage, so deleting users
  // is enough — but being explicit keeps a failure easy to diagnose.
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      usage_records, document_chunks, attachments, message_parts, messages,
      conversations, projects, user_settings, password_reset_tokens, sessions,
      guest_sessions, users
    RESTART IDENTITY CASCADE
  `);
});

afterAll(async () => {
  await settleRuns();
  await prisma.$disconnect();
});
