import { api } from '@/lib/api';
import type { SessionInfo, User } from '@/types/api';

export const authApi = {
  me: () => api.get<{ user: User }>('/auth/me').then((result) => result.user),

  login: (email: string, password: string) =>
    api.post<{ user: User }>('/auth/login', { email, password }).then((result) => result.user),

  register: (input: { name: string; email: string; password: string }) =>
    api.post<{ user: User }>('/auth/register', input).then((result) => result.user),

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
