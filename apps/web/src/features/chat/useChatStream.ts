import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { StreamStartError, parseSseData, streamSse } from '@/lib/sse';
import { errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { toast } from '@/components/ui/toast-store';
import type { Conversation, Message } from '@/types/api';
import { chatApi, type StreamDonePayload, type StreamErrorPayload, type StreamStartPayload, type StreamUsagePayload } from './chat.api';
import { useStreamStore } from './streamStore';

/**
 * Drives a generation from the browser.
 *
 * Responsibilities, in order:
 *   1. Open the SSE request and place the two new messages into the cache
 *      immediately, so the user sees their own message without a round-trip.
 *   2. Accumulate deltas into the stream store.
 *   3. On any terminal event, refetch the conversation from the database — the
 *      server's record is authoritative, not the tokens we happened to receive.
 *
 * Point 3 is what keeps a dropped connection from leaving a half-message on
 * screen that does not match what was stored.
 */

/** Remembers which run belongs to which conversation, so a refresh can re-attach. */
const RUN_KEY_PREFIX = 'atlas.run.';

function rememberRun(conversationId: string, runId: string): void {
  try {
    sessionStorage.setItem(RUN_KEY_PREFIX + conversationId, runId);
  } catch {
    /* Re-attachment is a nicety; polling covers the same case. */
  }
}

function recallRun(conversationId: string): string | null {
  try {
    return sessionStorage.getItem(RUN_KEY_PREFIX + conversationId);
  } catch {
    return null;
  }
}

function forgetRun(conversationId: string): void {
  try {
    sessionStorage.removeItem(RUN_KEY_PREFIX + conversationId);
  } catch {
    /* Non-fatal. */
  }
}

export interface SendInput {
  text: string;
  conversationId?: string;
  modelId?: string;
  attachmentIds?: string[];
}

export function useChatStream() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const abortRef = useRef<AbortController | null>(null);

  // Read the actions off the store *without* subscribing to it. Zustand action
  // identities are stable, so this hook never re-renders on a token — only the
  // components that actually select the streaming text do. Subscribing here
  // would re-render every consumer of `useChatStream` on every delta.
  const { begin, connecting, appendText, appendReasoning, setUsage, fail, reset } =
    useStreamStore.getState();

  /** Inserts or replaces a message in the cached list for a conversation. */
  const upsertMessage = useCallback(
    (conversationId: string, message: Message) => {
      client.setQueryData<{ items: Message[]; pageInfo: unknown }>(
        queryKeys.messages(conversationId),
        (old) => {
          const items = old?.items ?? [];
          const index = items.findIndex((item) => item.id === message.id);
          const next = index === -1 ? [...items, message] : items.map((m, i) => (i === index ? message : m));
          return { items: next.sort((a, b) => a.sequence - b.sequence), pageInfo: old?.pageInfo ?? { hasMore: false, nextCursor: null } };
        },
      );
    },
    [client],
  );

  /**
   * Consumes one SSE stream to completion.
   *
   * Shared by send / regenerate / continue / edit / re-attach — the transport
   * and terminal handling are identical, only the request differs.
   */
  const consume = useCallback(
    async (
      path: string,
      init: { method?: 'GET' | 'POST'; body?: unknown },
      options: { onConversation?: (conversation: Conversation) => void } = {},
    ) => {
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;

      let conversationId: string | null = null;
      let settled = false;

      try {
        for await (const event of streamSse(path, { ...init, signal: controller.signal })) {
          switch (event.event) {
            case 'start': {
              const payload = parseSseData<StreamStartPayload>(event);
              if (!payload) break;

              if (payload.conversation) {
                conversationId = payload.conversation.id;
                options.onConversation?.(payload.conversation);
                client.setQueryData(queryKeys.conversation(conversationId), payload.conversation);
              } else if (payload.messageId) {
                // A resumed run reports only its message; the conversation was
                // set by `connecting()` just before this stream opened, so read
                // it live rather than from a captured render.
                conversationId = useStreamStore.getState().conversationId;
              }

              const targetId = conversationId;
              if (targetId) {
                if (payload.userMessage) upsertMessage(targetId, payload.userMessage);
                if (payload.assistantMessage) upsertMessage(targetId, payload.assistantMessage);
                rememberRun(targetId, payload.runId);
                begin({
                  conversationId: targetId,
                  messageId: payload.assistantMessage?.id ?? payload.messageId ?? '',
                  runId: payload.runId,
                });
              }
              break;
            }

            case 'delta': {
              const payload = parseSseData<{ text: string }>(event);
              if (payload?.text) appendText(payload.text);
              break;
            }

            case 'reasoning': {
              const payload = parseSseData<{ text: string }>(event);
              if (payload?.text) appendReasoning(payload.text);
              break;
            }

            case 'usage': {
              const payload = parseSseData<StreamUsagePayload>(event);
              if (payload) {
                setUsage({ inputTokens: payload.inputTokens, outputTokens: payload.outputTokens });
              }
              break;
            }

            case 'title': {
              const payload = parseSseData<{ title: string }>(event);
              if (payload?.title && conversationId) {
                // Patch the title in place so the sidebar updates without a
                // refetch that would reorder the list mid-answer.
                const id = conversationId;
                client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) =>
                  old
                    ? {
                        ...old,
                        items: old.items.map((item) =>
                          item.id === id ? { ...item, title: payload.title } : item,
                        ),
                      }
                    : old,
                );
                client.setQueryData<Conversation>(queryKeys.conversation(id), (old) =>
                  old ? { ...old, title: payload.title } : old,
                );
              }
              break;
            }

            case 'done': {
              const payload = parseSseData<StreamDonePayload>(event);
              settled = true;
              if (conversationId) forgetRun(conversationId);
              await finalise(conversationId, payload?.status === 'CANCELLED');
              break;
            }

            case 'error': {
              const payload = parseSseData<StreamErrorPayload>(event);
              settled = true;
              if (conversationId) forgetRun(conversationId);
              fail(
                {
                  code: payload?.code ?? 'INTERNAL_ERROR',
                  message: payload?.message ?? 'The response could not be completed.',
                  retryable: payload?.retryable ?? false,
                  hasPartialText: payload?.hasPartialText ?? false,
                },
                payload?.messageId,
              );
              if (conversationId) {
                void client.invalidateQueries({ queryKey: queryKeys.messages(conversationId) });
              }
              break;
            }

            default:
              break;
          }
        }

        // The stream ended without a terminal event — the connection dropped.
        // The server keeps generating, so reconcile from the database.
        if (!settled) await finalise(conversationId, false);
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') {
          await finalise(conversationId, true);
          return;
        }

        if (error instanceof StreamStartError) {
          fail({ code: error.code, message: error.message, retryable: false, hasPartialText: false });
          // The guest limit has its own conversion dialog. Adding a toast on top
          // of it — plus an inline banner and the composer hint — would say the
          // same thing four times, which reads as a paywall rather than an offer.
          if (error.code !== 'GUEST_LIMIT_REACHED') {
            toast.error('Could not send message', error.message);
          }
          return;
        }

        fail({
          code: 'NETWORK_ERROR',
          message: errorMessage(error),
          retryable: true,
          hasPartialText: useStreamStore.getState().text.length > 0,
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }

      async function finalise(id: string | null, _cancelled: boolean): Promise<void> {
        const target = id ?? useStreamStore.getState().conversationId;
        if (target) {
          await client.invalidateQueries({ queryKey: queryKeys.messages(target) });
          void client.invalidateQueries({ queryKey: ['conversations'] });
        }
        reset();
      }
    },
    [client, upsertMessage, begin, appendText, appendReasoning, setUsage, fail, reset],
  );

  const send = useCallback(
    async (input: SendInput) => {
      connecting(input.conversationId ?? null);
      await consume(
        '/chat/stream',
        {
          method: 'POST',
          body: {
            conversationId: input.conversationId,
            message: input.text,
            modelId: input.modelId,
            attachmentIds: input.attachmentIds?.length ? input.attachmentIds : undefined,
          },
        },
        {
          onConversation: (conversation) => {
            // A brand-new conversation gets a URL as soon as it exists, so a
            // refresh mid-answer lands somewhere real. `replace` keeps the
            // empty-state screen out of the back-button history.
            if (!input.conversationId) {
              navigate(`/c/${conversation.id}`, { replace: true });
            }
          },
        },
      );
    },
    [connecting, consume, navigate],
  );

  const regenerate = useCallback(
    async (messageId: string, conversationId: string, modelId?: string) => {
      connecting(conversationId);
      await consume('/chat/regenerate', { method: 'POST', body: { messageId, modelId } });
    },
    [connecting, consume],
  );

  const continueResponse = useCallback(
    async (messageId: string, conversationId: string) => {
      connecting(conversationId);
      await consume('/chat/continue', { method: 'POST', body: { messageId } });
    },
    [connecting, consume],
  );

  const editMessage = useCallback(
    async (messageId: string, text: string, conversationId: string) => {
      connecting(conversationId);
      await consume('/chat/edit', { method: 'POST', body: { messageId, message: text } });
    },
    [connecting, consume],
  );

  /**
   * Stop generating.
   *
   * The server is told first, then the local reader is closed. Doing it in that
   * order means the partial answer is committed as CANCELLED rather than being
   * abandoned by a dropped socket.
   */
  const stop = useCallback(async () => {
    const { runId } = useStreamStore.getState();
    if (runId) {
      try {
        await chatApi.cancelRun(runId);
      } catch {
        // Falling through to the local abort is still the right outcome.
      }
    }
    abortRef.current?.abort();
  }, []);

  /** Re-attaches to a run left in flight by a reload. */
  const resume = useCallback(
    async (conversationId: string) => {
      const runId = recallRun(conversationId);
      if (!runId) return false;
      connecting(conversationId);
      await consume(`/chat/runs/${runId}/stream`, { method: 'GET' });
      return true;
    },
    [connecting, consume],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  return { send, regenerate, continueResponse, editMessage, stop, resume, hasStoredRun: recallRun };
}
