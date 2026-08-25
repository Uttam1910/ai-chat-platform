import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/crypto.js';
import { syncModelCatalog } from '../src/ai/services/model-catalog.service.js';

/**
 * Development seed.
 *
 * Idempotent — safe to run repeatedly. Contains no credentials beyond a
 * well-known local development password, and no provider API keys.
 */

const prisma = new PrismaClient();

const DEV_EMAIL = 'dev@atlas.local';
const DEV_PASSWORD = 'atlas-dev-password';

async function main(): Promise<void> {
  await syncModelCatalog();

  const passwordHash = await hashPassword(DEV_PASSWORD);

  const user = await prisma.user.upsert({
    where: { email: DEV_EMAIL },
    create: {
      email: DEV_EMAIL,
      name: 'Dev User',
      passwordHash,
      avatarColor: 'indigo',
      settings: { create: { theme: 'SYSTEM' } },
    },
    update: {},
  });

  const existing = await prisma.conversation.count({ where: { userId: user.id } });
  if (existing > 0) {
    console.log(`Seed complete — ${DEV_EMAIL} already has ${existing} conversations.`);
    return;
  }

  // Seeded conversations must point at a model that can actually serve a
  // follow-up message, or the very first thing a developer tries fails.
  const { getDefaultModel } = await import('../src/ai/services/model-catalog.service.js');
  const model = await getDefaultModel().catch(() => null);

  const project = await prisma.project.create({
    data: {
      userId: user.id,
      name: 'Onboarding',
      color: 'indigo',
      systemPrompt: 'Prefer concise answers with concrete examples.',
    },
  });

  const samples: { title: string; pinned?: boolean; turns: [string, string][] }[] = [
    {
      title: 'Postgres index strategy',
      pinned: true,
      turns: [
        [
          'When should I reach for a partial index in Postgres?',
          [
            'Use a partial index when queries consistently filter on a predicate that excludes most rows.',
            '',
            '```sql',
            'CREATE INDEX conversations_active_idx',
            '  ON conversations (user_id, last_message_at DESC)',
            '  WHERE deleted_at IS NULL;',
            '```',
            '',
            'The index only stores live rows, so it stays small and the planner can use it for exactly the query the application runs most.',
          ].join('\n'),
        ],
        [
          'Does the predicate have to match the query exactly?',
          'Not exactly, but the planner must be able to *prove* the query predicate implies the index predicate. `WHERE deleted_at IS NULL` matches an index built on the same expression; `WHERE deleted_at > now()` does not.',
        ],
      ],
    },
    {
      title: 'Streaming responses over SSE',
      turns: [
        [
          'Why use Server-Sent Events instead of WebSockets for AI responses?',
          [
            'The traffic is one-directional — the server pushes tokens and the client sends nothing back mid-stream — so a full duplex channel buys nothing.',
            '',
            'SSE also gives you three things for free:',
            '',
            '1. It is plain HTTP, so proxies, load balancers and HTTP/2 handle it without special configuration.',
            '2. Reconnection semantics are part of the protocol.',
            '3. It degrades to a normal response body, which makes it trivial to test with `curl`.',
          ].join('\n'),
        ],
      ],
    },
    {
      title: 'Draft: release notes',
      turns: [
        ['Help me outline release notes for a chat app update.', 'Here is a structure that works well:\n\n| Section | Purpose |\n| --- | --- |\n| Highlights | Two or three user-visible wins |\n| Improvements | Smaller changes, grouped by area |\n| Fixes | Bugs, phrased as the symptom that is gone |\n\nStart with the highlight that changes someone\'s day, not the one that was hardest to build.'],
      ],
    },
  ];

  for (const sample of samples) {
    const conversation = await prisma.conversation.create({
      data: {
        userId: user.id,
        title: sample.title,
        titleIsCustom: true,
        pinned: sample.pinned ?? false,
        modelId: model?.id ?? null,
        projectId: sample.title === 'Postgres index strategy' ? project.id : null,
        messageCount: sample.turns.length * 2,
        lastMessageAt: new Date(),
      },
    });

    let sequence = 1;
    for (const [question, answer] of sample.turns) {
      const userMessage = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          role: 'USER',
          status: 'COMPLETE',
          sequence: sequence++,
          parts: { create: [{ type: 'TEXT', position: 0, text: question }] },
        },
      });
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          status: 'COMPLETE',
          sequence: sequence++,
          parentId: userMessage.id,
          modelId: model?.id ?? null,
          finishReason: 'stop',
          parts: { create: [{ type: 'TEXT', position: 1, text: answer }] },
        },
      });
    }
  }

  console.log(`Seed complete.\n  email:    ${DEV_EMAIL}\n  password: ${DEV_PASSWORD}\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
