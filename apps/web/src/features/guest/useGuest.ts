import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { guestApi } from './guest.api';
import type { GuestStatus } from '@/types/api';

/**
 * Guest state.
 *
 * The server is the only authority on how much allowance is left. This query
 * mirrors it for display; it is never consulted to decide whether a message may
 * be sent. The composer stays enabled and the server refuses — which is the
 * only version that cannot be defeated from devtools.
 */
export function useGuestStatus(enabled = true) {
  return useQuery({
    queryKey: queryKeys.guestStatus,
    queryFn: guestApi.status,
    enabled,
    // Refetched after every send, so a short stale window is fine.
    staleTime: 5_000,
    retry: false,
  });
}

export function useMigrateGuest() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: guestApi.migrate,
    onSuccess: () => {
      // The conversations are now the account's; everything cached is stale.
      void client.invalidateQueries();
    },
  });
}

/** True when the caller is an anonymous visitor rather than an account holder. */
export function isGuestSession(status: GuestStatus | undefined, signedIn: boolean): boolean {
  if (signedIn) return false;
  return Boolean(status?.enabled);
}

/** Turns a thrown value into "the guest allowance is spent". */
export function isGuestLimitError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'GUEST_LIMIT_REACHED';
}
