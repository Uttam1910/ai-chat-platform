import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { authApi } from './auth.api';

/**
 * Authentication state.
 *
 * `/auth/me` is the single source of truth: a 401 means signed out, full stop.
 * No token is mirrored into JavaScript, so there is nothing for the client to
 * get out of sync with — or for a script injection to read.
 */
export function useCurrentUser() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: authApi.me,
    retry: false,
    staleTime: 5 * 60_000,
    // A 401 is an answer, not a failure to be retried or surfaced as an error
    // screen — it simply means "show the sign-in page".
  });
}

export function useAuth() {
  const { data: user, isLoading, isError, error } = useCurrentUser();
  const unauthenticated = isError && error instanceof ApiError && error.isAuthError;

  return {
    user: user ?? null,
    isLoading,
    isAuthenticated: Boolean(user),
    /** Distinguishes "not signed in" from "the request failed". */
    isUnauthenticated: unauthenticated || (!isLoading && !user),
    error: unauthenticated ? null : error,
  };
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) =>
      authApi.login(email, password),
    onSuccess: (user) => {
      client.setQueryData(queryKeys.me, user);
      // Anything cached for a previous user must not survive a sign-in.
      void client.invalidateQueries();
    },
  });
}

export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: authApi.register,
    onSuccess: (user) => {
      client.setQueryData(queryKeys.me, user);
      void client.invalidateQueries();
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      // Cleared even if the request failed: the intent was to sign out, and
      // leaving another user's data in the cache would be worse than a stale
      // server session that will expire on its own.
      client.clear();
    },
  });
}
