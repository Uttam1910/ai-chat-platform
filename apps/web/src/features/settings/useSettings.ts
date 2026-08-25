import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { queryKeys } from '@/lib/query';
import { errorMessage } from '@/lib/api';
import { toast } from '@/components/ui/toast-store';
import { useThemeStore } from '@/stores/theme';
import { chatApi } from '@/features/chat/chat.api';
import type { Settings } from '@/types/api';

/** Settings are account-only; a guest must not request them and get a 401. */
export function useSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: chatApi.settings,
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useModels() {
  return useQuery({
    queryKey: queryKeys.models,
    queryFn: chatApi.models,
    staleTime: 10 * 60_000,
  });
}

export function useUpdateSettings() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (input: Partial<Settings>) => chatApi.updateSettings(input),
    onMutate: async (input) => {
      // Settings toggles must feel immediate; the server call is a formality
      // from the user's point of view.
      await client.cancelQueries({ queryKey: queryKeys.settings });
      const previous = client.getQueryData<Settings>(queryKeys.settings);
      client.setQueryData<Settings>(queryKeys.settings, (old) =>
        old ? { ...old, ...input } : old,
      );
      return { previous };
    },
    onError: (error, _input, context) => {
      if (context?.previous) client.setQueryData(queryKeys.settings, context.previous);
      toast.error('Could not save settings', errorMessage(error));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

/** Adopts the account's stored theme once, on load. */
export function useSyncTheme(settings: Settings | undefined) {
  const hydrate = useThemeStore((state) => state.hydrate);
  const preference = useThemeStore((state) => state.preference);

  useEffect(() => {
    if (settings && settings.theme !== preference) hydrate(settings.theme);
    // Deliberately runs only when the server value arrives — later local
    // changes must not be reverted by this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.theme]);
}
