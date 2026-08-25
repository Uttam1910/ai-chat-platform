import { api } from '@/lib/api';
import type { GuestStatus, MigrationSummary } from '@/types/api';

export const guestApi = {
  /**
   * The visitor's standing.
   *
   * Safe to call before anyone has typed anything: it reports the full
   * allowance without creating a session, so an idle tab costs nothing.
   */
  status: () => api.get<GuestStatus>('/guest/status'),

  /** Claims the held guest conversation for the signed-in account. */
  migrate: () => api.post<MigrationSummary>('/guest/migrate', { confirm: true }),

  /** Ends the guest session and drops the cookie. */
  end: () => api.post<void>('/guest/end'),
};
