import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/**
 * Query client defaults.
 *
 * The important rule: never retry a 4xx. Retrying an unauthorised or
 * not-found request wastes time and, on an expired session, delays the redirect
 * to sign-in by several seconds.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status < 500) return false;
        return failureCount < 2;
      },
    },
    mutations: {
      retry: false,
    },
  },
});

export const queryKeys = {
  me: ['me'] as const,
  guestStatus: ['guest-status'] as const,
  models: ['models'] as const,
  settings: ['settings'] as const,
  projects: ['projects'] as const,
  usage: (days: number) => ['usage', days] as const,
  sessions: ['sessions'] as const,
  uploadCapabilities: ['upload-capabilities'] as const,
  conversations: (filter: string) => ['conversations', filter] as const,
  conversation: (id: string) => ['conversation', id] as const,
  messages: (id: string) => ['messages', id] as const,
  search: (query: string) => ['search', query] as const,
};
