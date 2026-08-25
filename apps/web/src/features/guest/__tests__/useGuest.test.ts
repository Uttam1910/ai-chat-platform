import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { isGuestLimitError, isGuestSession } from '../useGuest';
import { makeGuestStatus } from '@/test/utils';

describe('guest session detection', () => {
  it('treats a signed-in caller as an account holder regardless of guest state', () => {
    expect(isGuestSession(makeGuestStatus(), true)).toBe(false);
  });

  it('treats an anonymous caller as a guest when guest mode is on', () => {
    expect(isGuestSession(makeGuestStatus({ enabled: true }), false)).toBe(true);
  });

  it('is not a guest when guest mode is off or status is unknown', () => {
    expect(isGuestSession(makeGuestStatus({ enabled: false }), false)).toBe(false);
    expect(isGuestSession(undefined, false)).toBe(false);
  });
});

describe('guest limit detection', () => {
  it('recognises the structured limit error, and only that one', () => {
    expect(
      isGuestLimitError(
        new ApiError(403, { code: 'GUEST_LIMIT_REACHED', message: 'You have used all messages.' }),
      ),
    ).toBe(true);

    expect(isGuestLimitError(new ApiError(403, { code: 'FORBIDDEN', message: 'No.' }))).toBe(false);
    expect(isGuestLimitError(new ApiError(429, { code: 'RATE_LIMITED', message: 'Slow.' }))).toBe(false);
    expect(isGuestLimitError(new Error('network'))).toBe(false);
    expect(isGuestLimitError(null)).toBe(false);
  });
});
