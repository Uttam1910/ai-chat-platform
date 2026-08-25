import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { createVisitor, guestSessionOf, parseSse, registerUser, sendChat } from '../helpers.js';
import { getRunByMessage } from '../../src/modules/chat/run-registry.js';

/**
 * Guest isolation.
 *
 * Guest mode widened the set of callers that chat routes accept. These tests
 * exist to prove it did not widen what any of them can *reach*: a guest sees
 * their own session's data and nothing else, and account-only surfaces stay
 * shut to them entirely.
 */

async function guestWithConversation(message = 'my private guest notes') {
  const visitor = await createVisitor();
  const response = await sendChat(visitor, { message });
  expect(response.status).toBe(200);

  const start = parseSse(response.text).find((event) => event.event === 'start')!.data as {
    conversation: { id: string };
    userMessage: { id: string };
    assistantMessage: { id: string };
  };

  return {
    visitor,
    conversationId: start.conversation.id,
    userMessageId: start.userMessage.id,
    assistantMessageId: start.assistantMessage.id,
  };
}

describe('guest-to-guest isolation', () => {
  it('hides another guest’s conversation from every read path', async () => {
    const owner = await guestWithConversation();
    const other = await createVisitor();
    // Give the second visitor a session of their own.
    expect((await sendChat(other, { message: 'unrelated' })).status).toBe(200);

    const list = await other.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).not.toBe(owner.conversationId);

    await other.agent.get(`/api/conversations/${owner.conversationId}`).expect(404);
    await other.agent.get(`/api/conversations/${owner.conversationId}/messages`).expect(404);
    await other.agent.get(`/api/conversations/${owner.conversationId}/export`).expect(404);
    await other.agent.get(`/api/messages/${owner.userMessageId}`).expect(404);
  });

  it('refuses every write against another guest’s conversation', async () => {
    const owner = await guestWithConversation();
    const other = await createVisitor();
    expect((await sendChat(other, { message: 'unrelated' })).status).toBe(200);
    const csrf = other.csrfToken;

    await other.agent
      .patch(`/api/conversations/${owner.conversationId}`)
      .set('X-CSRF-Token', csrf)
      .send({ title: 'pwned' })
      .expect(404);
    await other.agent
      .delete(`/api/conversations/${owner.conversationId}`)
      .set('X-CSRF-Token', csrf)
      .expect(404);
    await other.agent
      .post(`/api/conversations/${owner.conversationId}/clear`)
      .set('X-CSRF-Token', csrf)
      .expect(404);
    await other.agent
      .post(`/api/conversations/${owner.conversationId}/duplicate`)
      .set('X-CSRF-Token', csrf)
      .expect(404);

    const untouched = await prisma.conversation.findUniqueOrThrow({
      where: { id: owner.conversationId },
    });
    expect(untouched.deletedAt).toBeNull();
    expect(untouched.title).not.toBe('pwned');
  });

  it('refuses to post into, regenerate or edit another guest’s conversation', async () => {
    const owner = await guestWithConversation();
    const other = await createVisitor();
    expect((await sendChat(other, { message: 'unrelated' })).status).toBe(200);

    const posted = await sendChat(other, {
      conversationId: owner.conversationId,
      message: 'inject',
    });
    expect(posted.status).toBe(404);

    await other.agent
      .post('/api/chat/regenerate')
      .set('X-CSRF-Token', other.csrfToken)
      .send({ messageId: owner.assistantMessageId })
      .expect(404);

    await other.agent
      .post('/api/chat/edit')
      .set('X-CSRF-Token', other.csrfToken)
      .send({ messageId: owner.userMessageId, message: 'rewritten' })
      .expect(404);

    // Two turns, still.
    expect(await prisma.message.count({ where: { conversationId: owner.conversationId } })).toBe(2);
  });

  it('refuses to cancel or attach to another guest’s run', async () => {
    const owner = await guestWithConversation();
    const other = await createVisitor();
    expect((await sendChat(other, { message: 'unrelated' })).status).toBe(200);

    const run = getRunByMessage(owner.assistantMessageId);
    expect(run).toBeDefined();

    await other.agent
      .post(`/api/chat/runs/${run!.id}/cancel`)
      .set('X-CSRF-Token', other.csrfToken)
      .expect(404);
    await other.agent.get(`/api/chat/runs/${run!.id}/stream`).expect(404);
  });

  it('cannot reach the search index at all', async () => {
    await guestWithConversation('a distinctive guest phrase about pelicans');
    const other = await createVisitor();
    expect((await sendChat(other, { message: 'unrelated' })).status).toBe(200);

    // Search stays account-only. Guests keep a handful of temporary
    // conversations, so cross-conversation search buys them little, and every
    // route not widened is a route that cannot leak.
    await other.agent.get('/api/search?q=pelicans').expect(401);
  });

  it('a registered user’s search never returns a guest’s conversation', async () => {
    await guestWithConversation('a distinctive guest phrase about pelicans');
    const user = await registerUser();

    const results = await user.client.agent.get('/api/search?q=pelicans').expect(200);
    expect(results.body.data).toHaveLength(0);
  });

  it('answers 404 to a caller with no session at all', async () => {
    const owner = await guestWithConversation();
    // A visitor who has never sent a message has no session, so a shared link
    // must read as "not found" rather than "sign in" — it was never theirs.
    const stranger = await createVisitor();

    await stranger.agent.get(`/api/conversations/${owner.conversationId}`).expect(404);
    await stranger.agent.get(`/api/conversations/${owner.conversationId}/messages`).expect(404);
    await stranger.agent.get(`/api/messages/${owner.userMessageId}`).expect(404);

    // The collection route still says 401: there is no id to conceal.
    await stranger.agent.get('/api/conversations').expect(401);
  });

  it('answers 404 for a well-formed id that does not exist', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'hello' })).status).toBe(200);

    // Enumeration gets the same answer as "someone else's": nothing.
    await visitor.agent.get('/api/conversations/00000000-0000-4000-8000-000000000000').expect(404);
    await visitor.agent.get('/api/messages/00000000-0000-4000-8000-000000000000').expect(404);
    await visitor.agent.get('/api/conversations/not-a-uuid').expect(422);
  });
});

describe('guest-to-account isolation', () => {
  it('cannot reach a registered user’s conversation', async () => {
    const user = await registerUser();
    const created = await user.client.agent
      .post('/api/conversations')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ title: 'Account only' })
      .expect(201);

    const conversationId: string = created.body.data.id;

    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'hello' })).status).toBe(200);

    await visitor.agent.get(`/api/conversations/${conversationId}`).expect(404);
    await visitor.agent.get(`/api/conversations/${conversationId}/messages`).expect(404);
    await visitor.agent
      .patch(`/api/conversations/${conversationId}`)
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ title: 'pwned' })
      .expect(404);

    const posted = await sendChat(visitor, { conversationId, message: 'inject' });
    expect(posted.status).toBe(404);
  });

  it('cannot reach account-only surfaces at all', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'hello' })).status).toBe(200);

    // `requireAuth` still governs these, and a guest is not an authenticated
    // principal — so guest mode added capability without opening a door.
    await visitor.agent.get('/api/auth/me').expect(401);
    await visitor.agent.get('/api/settings').expect(401);
    await visitor.agent.get('/api/projects').expect(401);
    await visitor.agent.get('/api/files').expect(401);
    await visitor.agent.get('/api/usage').expect(401);
    await visitor.agent.get('/api/auth/sessions').expect(401);

    await visitor.agent
      .post('/api/projects')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ name: 'Nope' })
      .expect(401);
    await visitor.agent
      .patch('/api/settings')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ theme: 'DARK' })
      .expect(401);
  });

  it('cannot upload files', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'hello' })).status).toBe(200);

    await visitor.agent
      .post('/api/files')
      .set('X-CSRF-Token', visitor.csrfToken)
      .attach('files', Buffer.from('data'), { filename: 'a.txt', contentType: 'text/plain' })
      .expect(401);
  });

  it('a registered user cannot reach a guest’s conversation either', async () => {
    const owner = await guestWithConversation();
    const user = await registerUser();

    await user.client.agent.get(`/api/conversations/${owner.conversationId}`).expect(404);
    await user.client.agent.get(`/api/messages/${owner.userMessageId}`).expect(404);

    const list = await user.client.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(0);
  });

  it('a guest cookie is ignored while a user is signed in', async () => {
    const visitor = await createVisitor();
    expect((await sendChat(visitor, { message: 'guest conversation' })).status).toBe(200);
    const guestSession = await guestSessionOf(visitor);

    // Sign in on the same agent, so both cookies are present.
    const user = await registerUser();
    const login = await visitor.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', visitor.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);
    expect(login.body.data.user.email).toBe(user.email);

    // Acting as the account: the guest conversation is not in their list …
    const list = await visitor.agent.get('/api/conversations').expect(200);
    expect(list.body.data).toHaveLength(0);

    // … and a new message belongs to the account, not the guest session.
    const sent = await sendChat(visitor, { message: 'now as a user' });
    expect(sent.status).toBe(200);

    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(conversation).toBeTruthy();

    // The guest allowance was not spent by the authenticated message.
    const after = await prisma.guestSession.findUniqueOrThrow({ where: { id: guestSession!.id } });
    expect(after.messageCount).toBe(1);
  });
});
