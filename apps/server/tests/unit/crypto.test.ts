import { describe, expect, it } from 'vitest';
import {
  generateToken,
  hashPassword,
  hashToken,
  sha256Hex,
  timingSafeEqualString,
  verifyPassword,
} from '../../src/lib/crypto.js';

describe('password hashing', () => {
  it('verifies the correct password and rejects a wrong one', async () => {
    const hash = await hashPassword('a-genuinely-long-password');
    expect(await verifyPassword('a-genuinely-long-password', hash)).toBe(true);
    expect(await verifyPassword('a-genuinely-long-passworD', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('never stores the plaintext, and salts every hash', async () => {
    const a = await hashPassword('identical-password-value');
    const b = await hashPassword('identical-password-value');

    expect(a).not.toContain('identical-password-value');
    // Different salts must produce different digests for the same input.
    expect(a).not.toBe(b);
    expect(await verifyPassword('identical-password-value', b)).toBe(true);
  });

  it('records its parameters so the cost can be raised later', async () => {
    const hash = await hashPassword('some-password-here-ok');
    const [algorithm, n, r, p, salt, digest] = hash.split('$');

    expect(algorithm).toBe('scrypt');
    expect(Number(n)).toBeGreaterThanOrEqual(2 ** 14);
    expect(Number(r)).toBeGreaterThan(0);
    expect(Number(p)).toBeGreaterThan(0);
    expect(salt.length).toBeGreaterThan(10);
    expect(digest.length).toBeGreaterThan(40);
  });

  it('rejects malformed stored hashes instead of throwing', async () => {
    for (const malformed of ['', 'garbage', 'scrypt$1$2$3', 'bcrypt$1$8$1$aa$bb', '$$$$$']) {
      await expect(verifyPassword('anything', malformed)).resolves.toBe(false);
    }
  });

  it('normalises Unicode so an equivalent password still verifies', async () => {
    // "é" as a single code point vs. "e" + combining acute.
    const composed = 'passwordé-long-enough';
    const decomposed = 'passwordé-long-enough';

    const hash = await hashPassword(composed);
    expect(await verifyPassword(decomposed, hash)).toBe(true);
  });
});

describe('tokens', () => {
  it('generates unguessable, unique tokens', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => generateToken()));
    expect(tokens.size).toBe(500);
    // 32 bytes of entropy, base64url encoded.
    expect([...tokens][0].length).toBeGreaterThanOrEqual(43);
    expect([...tokens][0]).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('hashes tokens deterministically to a SHA-256 digest', () => {
    const token = generateToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toBe(token);
    expect(hashToken(token)).not.toBe(hashToken(generateToken()));
  });

  it('compares strings without leaking length through an early return', () => {
    expect(timingSafeEqualString('abcdef', 'abcdef')).toBe(true);
    expect(timingSafeEqualString('abcdef', 'abcdeg')).toBe(false);
    expect(timingSafeEqualString('abc', 'abcdef')).toBe(false);
    expect(timingSafeEqualString('', '')).toBe(true);
  });

  it('checksums file content stably', () => {
    expect(sha256Hex(Buffer.from('hello'))).toBe(sha256Hex('hello'));
    expect(sha256Hex('hello')).not.toBe(sha256Hex('hello '));
  });
});
