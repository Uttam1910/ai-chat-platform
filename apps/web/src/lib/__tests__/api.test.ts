import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError, NetworkError, api, errorMessage, readCsrfToken } from '../api';

/** Runs a request expected to fail and returns the thrown value, typed. */
async function expectFailure<T = ApiError>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
    throw new Error('expected the request to fail');
  } catch (error) {
    return error as T;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'atlas_csrf=abc123';
});

describe('API client', () => {
  it('unwraps the data envelope', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ data: { id: 'c1' } })));
    await expect(api.get('/conversations/c1')).resolves.toEqual({ id: 'c1' });
  });

  it('sends the CSRF header on state-changing requests only', async () => {
    // Typed as `fetch` so the recorded calls keep their argument types.
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ data: null }));
    vi.stubGlobal('fetch', fetchMock);

    await api.get('/conversations');
    expect((fetchMock.mock.calls[0][1]!.headers as Headers).get('X-CSRF-Token')).toBeNull();

    await api.post('/conversations', { title: 'x' });
    expect((fetchMock.mock.calls[1][1]!.headers as Headers).get('X-CSRF-Token')).toBe('abc123');

    await api.delete('/conversations/c1');
    expect((fetchMock.mock.calls[2][1]!.headers as Headers).get('X-CSRF-Token')).toBe('abc123');
  });

  it('always sends cookies same-origin', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ data: null }));
    vi.stubGlobal('fetch', fetchMock);

    await api.get('/auth/me');
    expect(fetchMock.mock.calls[0][1]!.credentials).toBe('same-origin');
  });

  it('turns an error envelope into a typed ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Some fields need attention.',
              details: [{ field: 'email', message: 'Enter a valid email address.' }],
              requestId: 'req-1',
            },
          },
          422,
        ),
      ),
    );

    const error = await expectFailure(api.post('/auth/register', {}));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.status).toBe(422);
    expect(error.requestId).toBe('req-1');
    expect(error.fieldErrors()).toEqual({ email: 'Enter a valid email address.' });
  });

  it('identifies an authentication failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Sign in.' } }, 401)),
    );

    const error = await expectFailure(api.get('/auth/me'));
    expect(error.isAuthError).toBe(true);
  });

  it('produces a readable message when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502</html>', { status: 502 })));

    const error = await expectFailure(api.get('/models'));
    expect(error).toBeInstanceOf(ApiError);
    // Never the raw HTML.
    expect(error.message).not.toContain('<html>');
    expect(error.message).toMatch(/problem|could not/i);
  });

  it('reports a transport failure as a NetworkError, not a crash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));

    const error = await expectFailure<NetworkError>(api.get('/models'));
    expect(error).toBeInstanceOf(NetworkError);
    expect(errorMessage(error)).toMatch(/could not reach/i);
  });

  it('returns undefined for a 204 rather than trying to parse a body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(api.delete('/conversations/c1')).resolves.toBeUndefined();
  });

  it('propagates an abort instead of masking it as a network failure', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    vi.stubGlobal('fetch', vi.fn(async () => { throw abortError; }));

    await expect(api.get('/models')).rejects.toBe(abortError);
  });

  it('reads the CSRF cookie, and copes when it is absent', () => {
    expect(readCsrfToken()).toBe('abc123');
    document.cookie = 'atlas_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    expect(readCsrfToken()).toBe('');
  });
});
