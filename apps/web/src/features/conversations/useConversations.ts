import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query';
import { errorMessage } from '@/lib/api';
import { toast } from '@/components/ui/toast-store';
import type { Conversation } from '@/types/api';
import { conversationApi } from './conversation.api';

export type ConversationFilter = 'all' | 'pinned' | 'archived';

/**
 * `enabled` exists for the guest landing page: a visitor with no session yet
 * owns nothing, so asking would earn a 401 and show a "could not load" error
 * where the honest answer is "you have none yet".
 */
export function useConversations(filter: ConversationFilter = 'all', enabled = true) {
  return useQuery({
    queryKey: queryKeys.conversations(filter),
    queryFn: () => conversationApi.list(filter),
    enabled,
  });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.conversation(id ?? ''),
    queryFn: () => conversationApi.get(id!),
    enabled: Boolean(id),
  });
}

export function useMessages(conversationId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.messages(conversationId ?? ''),
    queryFn: () => conversationApi.messages(conversationId!),
    enabled: Boolean(conversationId),
    // The stream is the live source while generating; this query is what the
    // page reloads from, so it should not silently refetch mid-answer.
    staleTime: 10_000,
  });
}

/** Invalidates every conversation list, whichever filter is mounted. */
function invalidateLists(client: ReturnType<typeof useQueryClient>) {
  void client.invalidateQueries({ queryKey: ['conversations'] });
}

export function useUpdateConversation() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({ id, ...input }: { id: string } & Parameters<typeof conversationApi.update>[1]) =>
      conversationApi.update(id, input),

    // Optimistic: pinning and renaming should feel instant. The snapshot is
    // restored verbatim if the server disagrees.
    onMutate: async ({ id, ...input }) => {
      await client.cancelQueries({ queryKey: ['conversations'] });
      const snapshot = client.getQueriesData<{ items: Conversation[] }>({
        queryKey: ['conversations'],
      });

      client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) =>
        old
          ? {
              ...old,
              items: old.items.map((item) =>
                item.id === id
                  ? {
                      ...item,
                      ...(input.title !== undefined ? { title: input.title, titleIsCustom: true } : {}),
                      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
                    }
                  : item,
              ),
            }
          : old,
      );

      return { snapshot };
    },

    onError: (error, _variables, context) => {
      for (const [key, value] of context?.snapshot ?? []) client.setQueryData(key, value);
      toast.error('Could not update conversation', errorMessage(error));
    },

    onSettled: (_data, _error, variables) => {
      invalidateLists(client);
      void client.invalidateQueries({ queryKey: queryKeys.conversation(variables.id) });
    },
  });
}

export function useDeleteConversation() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => conversationApi.remove(id),
    onMutate: async (id) => {
      await client.cancelQueries({ queryKey: ['conversations'] });
      const snapshot = client.getQueriesData<{ items: Conversation[] }>({
        queryKey: ['conversations'],
      });
      client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) =>
        old ? { ...old, items: old.items.filter((item) => item.id !== id) } : old,
      );
      return { snapshot };
    },
    onError: (error, _id, context) => {
      for (const [key, value] of context?.snapshot ?? []) client.setQueryData(key, value);
      toast.error('Could not delete conversation', errorMessage(error));
    },
    onSettled: () => invalidateLists(client),
  });
}

export function useClearConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => conversationApi.clear(id),
    onSuccess: (_data, id) => {
      void client.invalidateQueries({ queryKey: queryKeys.messages(id) });
      invalidateLists(client);
      toast.success('Conversation cleared');
    },
    onError: (error) => toast.error('Could not clear conversation', errorMessage(error)),
  });
}

export function useDuplicateConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => conversationApi.duplicate(id),
    onSuccess: () => {
      invalidateLists(client);
      toast.success('Conversation duplicated');
    },
    onError: (error) => toast.error('Could not duplicate conversation', errorMessage(error)),
  });
}

export function useSearch(query: string) {
  return useQuery({
    queryKey: queryKeys.search(query),
    queryFn: () => conversationApi.search(query),
    enabled: query.trim().length >= 2,
    staleTime: 15_000,
  });
}
