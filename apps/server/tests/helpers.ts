import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';

/**
 * Test helpers.
 *
 * `agent` keeps the cookie jar, and `withCsrf` performs the same double-submit
 * dance a browser does — so the tests exercise the real CSRF path rather than
 * bypassing it.
 */

export const CSRF_COOKIE = 'atlas_csrf';

let app: Express | null = null;
export function getApp(): Express {
  app ??= createApp();
  return app;
}

export interface TestClient {
  agent: ReturnType<typeof request.agent>;
  csrfToken: string;
  /**
   * The guest token this client is holding, captured from Set-Cookie.
   *
   * Read from the response rather than from supertest's cookie jar, whose
   * `getCookies` takes a CookieAccessInfo rather than a URL and is easy to use
   * wrongly — a silent empty result would make these tests pass for the wrong
   * reason.
   */
  guestToken?: string;
}

/** Creates an agent that already holds a CSRF cookie. */
export async function createClient(): Promise<TestClient> {
  const agent = request.agent(getApp());
  const response = await agent.get('/api/health');
  const cookies = response.headers['set-cookie'] as unknown as string[] | undefined;
  const csrfCookie = (cookies ?? []).find((cookie) => cookie.startsWith(`${CSRF_COOKIE}=`));
  const csrfToken = csrfCookie?.split('=')[1]?.split(';')[0] ?? '';
  return { agent, csrfToken };
}

export interface TestUser {
  client: TestClient;
  id: string;
  email: string;
  password: string;
  name: string;
}

let counter = 0;

/** Registers a user and returns a signed-in client. */
export async function registerUser(overrides: Partial<TestUser> = {}): Promise<TestUser> {
  counter += 1;
  const email = overrides.email ?? `user${counter}-${Date.now()}@atlas.test`;
  const password = overrides.password ?? 'a-very-long-test-password';
  const name = overrides.name ?? `Test User ${counter}`;

  const client = await createClient();
  const response = await client.agent
    .post('/api/auth/register')
    .set('X-CSRF-Token', client.csrfToken)
    .send({ email, password, name })
    .expect(201);

  return { client, id: response.body.data.user.id, email, password, name };
}

/** Reads a full SSE response body into its parsed events. */
export function parseSse(body: string): { event: string; data: unknown }[] {
  const events: { event: string; data: unknown }[] = [];
  for (const block of body.split('\n\n')) {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    try {
      events.push({ event, data: JSON.parse(dataLines.join('\n')) });
    } catch {
      events.push({ event, data: dataLines.join('\n') });
    }
  }
  return events;
}

export function collectText(events: { event: string; data: unknown }[]): string {
  return events
    .filter((entry) => entry.event === 'delta')
    .map((entry) => (entry.data as { text: string }).text)
    .join('');
}

/** The model id served by the offline development provider. */
export const TEST_MODEL_ID = 'local-echo';

/**
 * A visitor with no account and no cookies but the CSRF token.
 *
 * The guest session cookie is deliberately *not* pre-created: minting it on the
 * first message is part of what these tests cover.
 */
export async function createVisitor(): Promise<TestClient> {
  return createClient();
}

/** Pulls a cookie value out of a response's Set-Cookie header. */
export function cookieFromResponse(response: request.Response, name: string): string | null {
  const raw = response.headers['set-cookie'] as unknown as string[] | undefined;
  const match = (raw ?? []).find((cookie) => cookie.startsWith(`${name}=`));
  if (!match) return null;
  const value = match.split('=')[1].split(';')[0];
  return value.length > 0 ? value : null;
}

/**
 * Sends a chat message as whoever the client currently is.
 *
 * Records the guest token the server hands back, so later assertions can look
 * up the exact session this client owns rather than guessing at "the newest".
 */
export async function sendChat(
  client: TestClient,
  body: Record<string, unknown>,
): Promise<request.Response> {
  const response = await client.agent
    .post('/api/chat/stream')
    .set('X-CSRF-Token', client.csrfToken)
    .send({ modelId: TEST_MODEL_ID, ...body });

  const issued = cookieFromResponse(response, 'atlas_guest');
  if (issued) client.guestToken = issued;
  return response;
}

export function guestCookieOf(client: TestClient): string | null {
  return client.guestToken ?? null;
}

/** The guest session row backing this client's cookie. */
export async function guestSessionOf(client: TestClient) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { hashToken } = await import('../src/lib/crypto.js');
  const token = client.guestToken;
  if (!token) return null;
  return prisma.guestSession.findUnique({ where: { tokenHash: hashToken(token) } });
}
