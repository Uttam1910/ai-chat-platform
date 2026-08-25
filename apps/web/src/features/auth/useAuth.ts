import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
    // Resolves to `null` when nobody is signed in, so the query settles into a
    // *success* state rather than a permanent error. That keeps `staleTime`
    // meaningful and stops a remount re-triggering a fetch.
    queryFn: authApi.me,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function useAuth() {
  const { data, isPending, isFetched, isError, error } = useCurrentUser();
  const user = data ?? null;

  return {
    user,
    /** True only until the first answer arrives — never during a refetch. */
    isLoading: isPending && !isFetched,
    isAuthenticated: Boolean(user),
    /** A settled answer of "nobody". */
    isUnauthenticated: isFetched && !user,
    error: isError ? error : null,
  };
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) =>
      authApi.login(email, password),
    onSuccess: (result) => {
      client.setQueryData(queryKeys.me, result.user);
      // Anything cached for a previous user — or for the guest session that
      // just stopped being the identity — must not survive a sign-in.
      void client.invalidateQueries();
    },
  });
}

export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: authApi.register,
    onSuccess: (result) => {
      client.setQueryData(queryKeys.me, result.user);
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
