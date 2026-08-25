import { ApiError, api } from '@/lib/api';
import type { MigrationSummary, PendingMigration, SessionInfo, User } from '@/types/api';

export interface LoginResult {
  user: User;
  /** Present when a guest session is held and has something worth keeping. */
  pendingGuestMigration: PendingMigration | null;
}

export interface RegisterResult {
  user: User;
  /** Registration migrates automatically; this reports what moved. */
  migration: MigrationSummary | null;
}

export const authApi = {
  /**
   * The current account, or `null` when there is not one.
   *
   * A 401 here is an *answer*, not a failure: it means "nobody is signed in".
   * Modelling it as an error left the query permanently in an error state,
   * which React Query re-enters as `pending` on every remount — so anything
   * gating on `isLoading` would flicker, and anything remounting as a result
   * would refetch, which is a loop. Guest mode made that path reachable.
   */
  me: async (): Promise<User | null> => {
    try {
      const result = await api.get<{ user: User }>('/auth/me');
      return result.user;
    } catch (error) {
      if (error instanceof ApiError && error.isAuthError) return null;
      throw error;
    }
  },

  login: (email: string, password: string) =>
    api.post<LoginResult>('/auth/login', { email, password }),

  register: (input: { name: string; email: string; password: string }) =>
    api.post<RegisterResult>('/auth/register', input),

  logout: () => api.post<void>('/auth/logout'),

  updateProfile: (input: { name?: string; avatarColor?: string }) =>
    api.patch<{ user: User }>('/auth/me', input).then((result) => result.user),

  changePassword: (currentPassword: string, newPassword: string) =>
    api.post<void>('/auth/password/change', { currentPassword, newPassword }),

  requestPasswordReset: (email: string) =>
    api.post<{ message: string; resetUrl?: string }>('/auth/password/forgot', { email }),

  resetPassword: (token: string, password: string) =>
    api.post<void>('/auth/password/reset', { token, password }),

  listSessions: () =>
    api.get<{ sessions: SessionInfo[] }>('/auth/sessions').then((result) => result.sessions),

  revokeAllSessions: () => api.post<{ revoked: number }>('/auth/sessions/revoke-all'),
};
