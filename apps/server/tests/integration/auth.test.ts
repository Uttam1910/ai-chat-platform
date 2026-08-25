import { describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma.js';
import { createClient, getApp, registerUser } from '../helpers.js';
import request from 'supertest';

describe('authentication', () => {
  it('registers a user, hashes the password and creates a session', async () => {
    const client = await createClient();

    const response = await client.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: 'New.User@Atlas.test', password: 'a-very-long-test-password', name: 'New User' })
      .expect(201);

    expect(response.body.data.user.email).toBe('new.user@atlas.test');
    // The response must never carry the hash, let alone the password.
    expect(JSON.stringify(response.body)).not.toContain('password');

    const stored = await prisma.user.findUniqueOrThrow({ where: { email: 'new.user@atlas.test' } });
    expect(stored.kind).toBe('REGISTERED');
    expect(stored.passwordHash).not.toContain('a-very-long-test-password');
    expect(stored.passwordHash?.startsWith('scrypt$')).toBe(true);

    // Registration signs the user in.
    await client.agent.get('/api/auth/me').expect(200);

    // Settings are provisioned in the same transaction.
    const settings = await prisma.userSettings.findUnique({ where: { userId: stored.id } });
    expect(settings).not.toBeNull();
  });

  it('rejects a duplicate email without revealing the existing account', async () => {
    const user = await registerUser();
    const client = await createClient();

    const response = await client.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email, password: 'another-long-password', name: 'Impostor' })
      .expect(409);

    expect(response.body.error.code).toBe('CONFLICT');
  });

  it('enforces the password policy', async () => {
    const client = await createClient();
    const response = await client.agent
      .post('/api/auth/register')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: 'weak@atlas.test', password: 'short', name: 'Weak' })
      .expect(422);

    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toContainEqual(
      expect.objectContaining({ field: 'password' }),
    );
    expect(await prisma.user.count({ where: { email: 'weak@atlas.test' } })).toBe(0);
  });

  it('signs in with correct credentials and refuses wrong ones', async () => {
    const user = await registerUser();
    const client = await createClient();

    await client.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);

    const failure = await client.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email, password: 'wrong-password-entirely' })
      .expect(401);

    expect(failure.body.error.code).toBe('UNAUTHORIZED');
  });

  it('gives the same answer for an unknown email as for a wrong password', async () => {
    const user = await registerUser();
    const client = await createClient();

    const wrongPassword = await client.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email, password: 'wrong-password-entirely' })
      .expect(401);

    const unknownEmail = await client.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: 'nobody@atlas.test', password: 'wrong-password-entirely' })
      .expect(401);

    // Identical wording: the endpoint must not be usable to enumerate accounts.
    expect(unknownEmail.body.error.message).toBe(wrongPassword.body.error.message);
  });

  it('requires authentication for protected routes', async () => {
    const anonymous = await createClient();
    await anonymous.agent.get('/api/auth/me').expect(401);
    await anonymous.agent.get('/api/conversations').expect(401);
    await anonymous.agent.get('/api/settings').expect(401);
    await anonymous.agent.get('/api/usage').expect(401);
  });

  it('revokes the session on sign-out', async () => {
    const user = await registerUser();

    await user.client.agent.get('/api/auth/me').expect(200);
    await user.client.agent
      .post('/api/auth/logout')
      .set('X-CSRF-Token', user.client.csrfToken)
      .expect(204);
    await user.client.agent.get('/api/auth/me').expect(401);

    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
  });

  it('stores only a hash of the session token', async () => {
    const user = await registerUser();
    const sessions = await prisma.session.findMany({ where: { userId: user.id } });

    expect(sessions).toHaveLength(1);
    // A SHA-256 hex digest, not the opaque base64url cookie value.
    expect(sessions[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects an expired session', async () => {
    const user = await registerUser();
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await user.client.agent.get('/api/auth/me').expect(401);
  });

  it('revokes other sessions when the password changes', async () => {
    const user = await registerUser();

    // A second sign-in from "another device".
    const other = await createClient();
    await other.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', other.csrfToken)
      .send({ email: user.email, password: user.password })
      .expect(200);
    await other.agent.get('/api/auth/me').expect(200);

    await user.client.agent
      .post('/api/auth/password/change')
      .set('X-CSRF-Token', user.client.csrfToken)
      .send({ currentPassword: user.password, newPassword: 'a-brand-new-long-password' })
      .expect(204);

    // The other device is signed out; the acting session is re-issued.
    await other.agent.get('/api/auth/me').expect(401);
    await user.client.agent.get('/api/auth/me').expect(200);
  });

  it('does not disclose whether an address exists during password reset', async () => {
    const user = await registerUser();
    const client = await createClient();

    const known = await client.agent
      .post('/api/auth/password/forgot')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email })
      .expect(200);

    const unknown = await client.agent
      .post('/api/auth/password/forgot')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: 'ghost@atlas.test' })
      .expect(200);

    expect(known.body.data.message).toBe(unknown.body.data.message);
  });

  it('completes a password reset and invalidates the token', async () => {
    const user = await registerUser();
    const client = await createClient();

    const requested = await client.agent
      .post('/api/auth/password/forgot')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ email: user.email })
      .expect(200);

    const token = new URL(requested.body.data.resetUrl).searchParams.get('token')!;
    expect(token).toBeTruthy();

    await client.agent
      .post('/api/auth/password/reset')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ token, password: 'the-newly-reset-password' })
      .expect(204);

    // The new password works…
    const fresh = await createClient();
    await fresh.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', fresh.csrfToken)
      .send({ email: user.email, password: 'the-newly-reset-password' })
      .expect(200);

    // …and the token cannot be replayed.
    await client.agent
      .post('/api/auth/password/reset')
      .set('X-CSRF-Token', client.csrfToken)
      .send({ token, password: 'yet-another-password-here' })
      .expect(400);
  });
});

describe('CSRF protection', () => {
  it('rejects a state-changing request with no CSRF header', async () => {
    const client = await createClient();
    const response = await client.agent
      .post('/api/auth/login')
      .send({ email: 'a@atlas.test', password: 'a-very-long-test-password' })
      .expect(403);

    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a mismatched CSRF token', async () => {
    const client = await createClient();
    await client.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', 'not-the-cookie-value')
      .send({ email: 'a@atlas.test', password: 'a-very-long-test-password' })
      .expect(403);
  });

  it('allows safe methods without a token', async () => {
    await request(getApp()).get('/api/health').expect(200);
  });
});
