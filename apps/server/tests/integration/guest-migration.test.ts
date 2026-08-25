import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { migrateGuestSession } from '../../src/modules/guest/guest.migration.js';
import { createVisitor, guestSessionOf, parseSse, registerUser, sendChat, type TestClient } from '../helpers.js';

/**
 * Converting a guest into an account holder.
 *
 * The conversation a visitor was in the middle of is the reason they signed up,
 * so these tests are as much about what must *not* happen — duplication, loss,
 * a stranger's data attaching itself to an account — as about the happy path.
 */

let sequence = 0;
function credentials() {
  sequence += 1;
  return {
    email: `convert${sequence}-${Date.now()}@atlas.test`,
    password: 'a-very-long-test-password',
    name: `Converted ${sequence}`,
  };
}

async function guestWith(messages: string[]): Promise<{ visitor: TestClient; conversationId: string }> {
  const visitor = await createVisitor();
  let conversationId = '';

  for (const message of messages) {
    const response = await sendChat(visitor, {
      conversationId: conversationId || undefined,
      message,
    });
    expect(response.status).toBe(200);
    if (!conversationId) {
      conversationId = (
        parseSse(response.text).find((event) => event.event === 'start')!.data as {
          conversation: { id: string };
        }
      ).conversation.id;
    }
  }

  return { visitor, conversationId };
}

describe('migration on registration', () => {
  it('moves the conversation to the new account, intact and in place', async () => {
    const { visitor, conversationId } = await guestWith(['First question', 'Second question']);
    const guestSession = await guestSessionOf(visitor);
    const guestUserId = guestSession!.userId!;

    const before = await prisma.message.findMany({
      where: { conversationId },
      include: { parts: true },
      orderBy: { sequence: 'asc' },
    });
    const beforeTitle = (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } })).title;

    const account = credentials();
    const response = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(account)
      .expect(201);

    expect(response.body.data.migration).toMatchObject({
      migrated: true,
      alreadyMigrated: false,
      conversations: 1,
      messages: 4,
    });

    const userId: string = response.body.data.user.id;

    // Same conversation row — same id, so a URL the visitor had open still works.
    const after = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(after.userId).toBe(userId);
    expect(after.title).toBe(beforeTitle);

    // Same messages: same ids, order, sequences, timestamps and parts.
    const afterMessages = await prisma.message.findMany({
      where: { conversationId },
      include: { parts: true },
      orderBy: { sequence: 'asc' },
    });
    expect(afterMessages.map((m) => m.id)).toEqual(before.map((m) => m.id));
    expect(afterMessages.map((m) => m.sequence)).toEqual(before.map((m) => m.sequence));
    expect(afterMessages.map((m) => m.createdAt.toISOString())).toEqual(
      before.map((m) => m.createdAt.toISOString()),
    );
    expect(afterMessages.map((m) => m.parts.map((p) => p.text).join(''))).toEqual(
      before.map((m) => m.parts.map((p) => p.text).join('')),
    );

    // Nothing was duplicated.
    expect(await prisma.conversation.count()).toBe(1);
    expect(await prisma.message.count()).toBe(4);

    // The shadow user is gone and left no orphans behind.
    expect(await prisma.user.findUnique({ where: { id: guestUserId } })).toBeNull();
    expect(await prisma.user.count({ where: { kind: 'GUEST' } })).toBe(0);
    expect(await prisma.conversation.count({ where: { userId: guestUserId } })).toBe(0);

    // The session is marked spent rather than deleted, which is what makes a
    // repeat call a no-op.
    const spent = await prisma.guestSession.findUniqueOrThrow({ where: { id: guestSession!.id } });
    expect(spent.migratedAt).not.toBeNull();
    expect(spent.migratedToUser).toBe(userId);
    expect(spent.userId).toBeNull();
  });

  it('carries usage records across, so accounting is not lost', async () => {
    const { visitor } = await guestWith(['Track this']);
    const guestSession = await guestSessionOf(visitor);
    const guestUserId = guestSession!.userId!;

    expect(await prisma.usageRecord.count({ where: { userId: guestUserId } })).toBeGreaterThan(0);

    const response = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    const userId: string = response.body.data.user.id;
    expect(await prisma.usageRecord.count({ where: { userId } })).toBeGreaterThan(0);
    expect(await prisma.usageRecord.count({ where: { userId: guestUserId } })).toBe(0);
  });

  it('migrates every conversation, not just the newest', async () => {
    const visitor = await createVisitor();
    for (const message of ['Chat one', 'Chat two', 'Chat three']) {
      expect((await sendChat(visitor, { message })).status).toBe(200);
    }
    expect(await prisma.conversation.count()).toBe(3);

    const response = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    expect(response.body.data.migration.conversations).toBe(3);
    expect(
      await prisma.conversation.count({ where: { userId: response.body.data.user.id } }),
    ).toBe(3);
  });

  it('registers cleanly when the visitor never chatted', async () => {
    const visitor = await createVisitor();

    const response = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    // No guest session was ever minted, so there is nothing to report.
    expect(response.body.data.migration).toBeNull();
    expect(await prisma.conversation.count()).toBe(0);
  });

  it('reports nothing to migrate when the guest session has no conversations', async () => {
    const visitor = await createVisitor();
    // Mint a session without producing a conversation.
    await sendChat(visitor, { message: '' });

    const response = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    expect(response.body.data.migration?.conversations ?? 0).toBe(0);
  });

  it('lets the new account continue the very same conversation', async () => {
    const { visitor, conversationId } = await guestWith(['Where were we?']);

    await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    // Same conversation id, now as an authenticated user.
    const messages = await visitor.agent
      .get(`/api/conversations/${conversationId}/messages`)
      .expect(200);
    expect(messages.body.data).toHaveLength(2);

    const continued = await sendChat(visitor, { conversationId, message: 'Carrying on' });
    expect(continued.status).toBe(200);

    expect(await prisma.message.count({ where: { conversationId } })).toBe(4);
  });
});

describe('migration is idempotent', () => {
  it('is a no-op the second time it is called', async () => {
    const { visitor, conversationId } = await guestWith(['Only once']);
    const guestSession = await guestSessionOf(visitor);

    const user = await registerUser();
    const first = await migrateGuestSession(guestSession!.id, user.id);
    expect(first).toMatchObject({ migrated: true, alreadyMigrated: false, conversations: 1 });

    const second = await migrateGuestSession(guestSession!.id, user.id);
    expect(second).toMatchObject({ migrated: false, alreadyMigrated: true, conversations: 0 });

    // Still exactly one conversation and two messages.
    expect(await prisma.conversation.count({ where: { userId: user.id } })).toBe(1);
    expect(await prisma.message.count({ where: { conversationId } })).toBe(2);
  });

  it('survives concurrent calls without duplicating anything', async () => {
    const { visitor } = await guestWith(['Race me']);
    const guestSession = await guestSessionOf(visitor);
    const user = await registerUser();

    const results = await Promise.all(
      Array.from({ length: 5 }, () => migrateGuestSession(guestSession!.id, user.id)),
    );

    // The row lock serialises them: exactly one performs the work.
    expect(results.filter((r) => r.migrated)).toHaveLength(1);
    expect(results.filter((r) => r.alreadyMigrated)).toHaveLength(4);
    expect(await prisma.conversation.count({ where: { userId: user.id } })).toBe(1);
    expect(await prisma.message.count()).toBe(2);
  });

  it('cannot be replayed with the spent guest cookie', async () => {
    const { visitor } = await guestWith(['Spend me']);

    await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    // The cookie was cleared, and even if replayed the session is marked spent.
    const status = await visitor.agent.get('/api/guest/status').expect(200);
    expect(status.body.data.active).toBe(false);

    expect(await prisma.conversation.count()).toBe(1);
  });

  it('a second registration in the same browser starts clean', async () => {
    const { visitor } = await guestWith(['First identity']);

    const firstAccount = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    await visitor.agent.post('/api/auth/logout').set('X-CSRF-Token', visitor.csrfToken).expect(204);

    const secondAccount = await visitor.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send(credentials())
      .expect(201);

    // The conversation belongs to the first account and did not follow along.
    expect(secondAccount.body.data.migration).toBeNull();
    expect(
      await prisma.conversation.count({ where: { userId: firstAccount.body.data.user.id } }),
    ).toBe(1);
    expect(
      await prisma.conversation.count({ where: { userId: secondAccount.body.data.user.id } }),
    ).toBe(0);
  });
});

describe('migration on sign-in', () => {
  it('does not migrate automatically, but reports what is on offer', async () => {
    const user = await registerUser();
    const { visitor, conversationId } = await guestWith(['Guest work in progress']);

    const login = await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    expect(login.body.data.pendingGuestMigration).toMatchObject({ conversations: 1, messages: 2 });

    // Nothing moved without consent — the machine may not be theirs.
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.userId).not.toBe(user.id);
  });

  it('migrates once the user confirms', async () => {
    const user = await registerUser();
    const { visitor, conversationId } = await guestWith(['Save me please']);

    await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    const migrated = await visitor.agent
      .post('/api/guest/migrate')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ confirm: true })
      .expect(200);

    expect(migrated.body.data).toMatchObject({ migrated: true, conversations: 1 });

    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.userId).toBe(user.id);
  });

  it('refuses to migrate without explicit confirmation', async () => {
    const user = await registerUser();
    const { visitor, conversationId } = await guestWith(['Do not take me']);

    await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    await visitor.agent
      .post('/api/guest/migrate')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ confirm: false })
      .expect(400);

    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.userId).not.toBe(user.id);
  });

  it('leaves the account’s existing conversations untouched', async () => {
    const user = await registerUser();
    const existing = await user.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ title: 'Already mine' })
      .expect(201);

    const { visitor } = await guestWith(['Newly arrived']);
    await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);
    await visitor.agent
      .post('/api/guest/migrate')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ confirm: true })
      .expect(200);

    // Both survive; nothing was overwritten.
    const conversations = await prisma.conversation.findMany({ where: { userId: user.id } });
    expect(conversations).toHaveLength(2);
    expect(conversations.map((c) => c.id)).toContain(existing.body.data.id);
    expect(
      await prisma.conversation.findUniqueOrThrow({ where: { id: existing.body.data.id } }),
    ).toMatchObject({ title: 'Already mine' });
  });

  it('reports nothing pending when the visitor has no guest conversations', async () => {
    const user = await registerUser();
    const visitor = await createVisitor();

    const login = await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    expect(login.body.data.pendingGuestMigration).toBeNull();
  });
});

describe('unauthorised migration', () => {
  it('refuses a migration request from an anonymous caller', async () => {
    const { visitor } = await guestWith(['Mine alone']);

    await visitor.agent
      .post('/api/guest/migrate')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ confirm: true })
      .expect(401);
  });

  it('refuses to migrate into a guest account', async () => {
    const { visitor } = await guestWith(['Source']);
    const source = await guestSessionOf(visitor);

    const thief = await createVisitor();
    expect((await sendChat(thief, { message: 'Destination' })).status).toBe(200);
    const thiefSession = await guestSessionOf(thief);

    // A guest may not claim another guest's data.
    await expect(migrateGuestSession(source!.id, thiefSession!.userId!)).rejects.toThrow(
      /only be claimed by an active account/i,
    );

    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { userId: source!.userId! },
    });
    expect(conversation.userId).toBe(source!.userId);
  });

  it('refuses to migrate into an account that does not exist', async () => {
    const { visitor } = await guestWith(['Orphan']);
    const session = await guestSessionOf(visitor);

    await expect(
      migrateGuestSession(session!.id, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toThrow(/only be claimed by an active account/i);

    // Untouched: still owned by the guest, still unspent.
    const after = await prisma.guestSession.findUniqueOrThrow({ where: { id: session!.id } });
    expect(after.migratedAt).toBeNull();
    expect(after.userId).toBe(session!.userId);
  });

  it('refuses to migrate into a suspended account', async () => {
    const user = await registerUser();
    await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });

    const { visitor } = await guestWith(['Blocked']);
    const session = await guestSessionOf(visitor);

    await expect(migrateGuestSession(session!.id, user.id)).rejects.toThrow();
    expect(
      (await prisma.guestSession.findUniqueOrThrow({ where: { id: session!.id } })).migratedAt,
    ).toBeNull();
  });

  it('does nothing for an unknown session id', async () => {
    const user = await registerUser();
    const result = await migrateGuestSession('00000000-0000-4000-8000-000000000000', user.id);
    expect(result).toMatchObject({ migrated: false, alreadyMigrated: false, conversations: 0 });
  });
});

describe('migration rolls back on failure', () => {
  it('leaves every row untouched when the transaction aborts', async () => {
    const { visitor, conversationId } = await guestWith(['Atomic or nothing']);
    const session = await guestSessionOf(visitor);
    const guestUserId = session!.userId!;
    const user = await registerUser();

    // Break the shadow user's link so the in-transaction guard trips *after*
    // the lock is taken but before anything is committed.
    await prisma.user.update({ where: { id: guestUserId }, data: { kind: 'REGISTERED', email: `x-${Date.now()}@atlas.test`, passwordHash: 'scrypt$1$2$3$aa$bb' } });

    await expect(migrateGuestSession(session!.id, user.id)).rejects.toThrow(
      /not linked to a guest account/i,
    );

    // Nothing moved, nothing was marked spent, nothing was deleted.
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conversation.userId).toBe(guestUserId);

    const after = await prisma.guestSession.findUniqueOrThrow({ where: { id: session!.id } });
    expect(after.migratedAt).toBeNull();
    expect(after.revokedAt).toBeNull();
    expect(after.userId).toBe(guestUserId);

    expect(await prisma.user.findUnique({ where: { id: guestUserId } })).not.toBeNull();
    expect(await prisma.message.count({ where: { conversationId } })).toBe(2);
  });
});
