import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, MessageSquareText } from 'lucide-react';
import { MobileMenuButton } from '@/layouts/AppLayout';
import { ModelSelector } from '@/features/chat/ModelSelector';
import { Composer } from '@/features/chat/Composer';
import { MessageList, MessageListSkeleton } from '@/features/chat/MessageList';
import { useChatStream } from '@/features/chat/useChatStream';
import { useStreamStore } from '@/features/chat/streamStore';
import { useAttachments } from '@/features/chat/useAttachments';
import { useMessages, useConversation } from '@/features/conversations/useConversations';
import { useModels, useSettings, useSyncTheme } from '@/features/settings/useSettings';
import { EmptyState, ErrorState } from '@/components/ui/Feedback';
import { errorMessage, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { User } from '@/types/api';

/**
 * The conversation screen.
 *
 * One component owns the wiring; the pieces that do the work — list, composer,
 * stream — are separate and independently testable. What lives here is only
 * what genuinely spans them: which model is selected, what to do when a message
 * is sent, and what to show when there is nothing yet.
 */

const SUGGESTIONS = [
  'Explain the tradeoffs between optimistic and pessimistic locking.',
  'Review this SQL query for performance problems.',
  'Draft a migration plan for moving a service to a new database.',
  'Summarise the key points from an attached document.',
];

interface ChatPageProps {
  user: User;
}

export function ChatPage({ user }: ChatPageProps) {
  const { id: conversationId } = useParams<{ id: string }>();

  const { data: settings } = useSettings();
  const { data: models = [], isLoading: modelsLoading } = useModels();
  const conversation = useConversation(conversationId);
  const messagesQuery = useMessages(conversationId);
  useSyncTheme(settings);

  // Narrow selectors: the page must not re-render on every token. The
  // transcript subscribes to the streaming text itself.
  const phase = useStreamStore((state) => state.phase);
  const streamError = useStreamStore((state) => state.error);
  const streamMessageId = useStreamStore((state) => state.messageId);
  const isStreaming = phase === 'connecting' || phase === 'streaming';
  const chat = useChatStream();

  const attachments = useAttachments(conversationId);

  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const resumedRef = useRef<string | null>(null);

  const availableModels = useMemo(() => models.filter((model) => model.available), [models]);
  const anyModelAvailable = availableModels.length > 0;

  // Model precedence: an explicit pick this session → the conversation's last
  // model → the user's default → whatever the server offers first.
  //
  // Each candidate is checked against the *available* list before being used.
  // A conversation remembers the model it last ran on, and that model may since
  // have lost its API key or been disabled; sending it anyway would earn a
  // rejection from the server, which is right to refuse but leaves the user
  // stuck. Falling forward to a usable model keeps the composer working.
  const preferredModelId =
    selectedModelId ?? conversation.data?.modelId ?? settings?.defaultModelId ?? null;

  const preferredIsAvailable =
    preferredModelId !== null && availableModels.some((model) => model.id === preferredModelId);

  const effectiveModelId = preferredIsAvailable
    ? preferredModelId
    : (availableModels[0]?.id ?? null);

  /** The conversation's original model exists but can no longer be used. */
  const substitutedModel =
    !preferredIsAvailable && preferredModelId !== null && anyModelAvailable
      ? models.find((model) => model.id === preferredModelId)
      : undefined;

  // Re-attach to a generation that was still running when the page reloaded.
  useEffect(() => {
    if (!conversationId || isStreaming) return;
    if (resumedRef.current === conversationId) return;
    resumedRef.current = conversationId;
    void chat.resume(conversationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  // Escape stops generation — the same key that dismisses everything else.
  useEffect(() => {
    if (!isStreaming) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void chat.stop();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isStreaming, chat]);

  const send = useCallback(
    (text: string) => {
      const attachmentIds = attachments.attachments.map((file) => file.id);
      attachments.clear();
      void chat.send({
        text,
        conversationId,
        modelId: effectiveModelId ?? undefined,
        attachmentIds,
      });
    },
    [attachments, chat, conversationId, effectiveModelId],
  );

  const messages = messagesQuery.data?.items ?? [];
  const showEmptyState = !conversationId || (messages.length === 0 && !messagesQuery.isLoading);

  const notFound =
    conversation.isError && conversation.error instanceof ApiError && conversation.error.status === 404;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-3 sm:px-4">
        <MobileMenuButton />

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[13.5px] font-medium text-primary">
            {conversation.data?.title ?? (conversationId ? '' : 'New chat')}
          </h1>
        </div>

        <div className="hidden sm:block">
          <ModelSelector
            models={models}
            selectedId={effectiveModelId}
            onSelect={setSelectedModelId}
            disabled={isStreaming || modelsLoading}
          />
        </div>
      </header>

      {/* Body */}
      {notFound ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={MessageSquareText}
            title="Conversation not found"
            description="It may have been deleted. Start a new chat from the sidebar."
          />
        </div>
      ) : messagesQuery.isLoading ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <MessageListSkeleton />
        </div>
      ) : messagesQuery.isError ? (
        <div className="flex flex-1 items-center justify-center">
          <ErrorState
            title="Could not load this conversation"
            message={errorMessage(messagesQuery.error)}
            onRetry={() => void messagesQuery.refetch()}
          />
        </div>
      ) : showEmptyState ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4">
          <div className="w-full max-w-2xl py-10 text-center">
            <h2 className="text-[22px] font-semibold tracking-tight text-primary">
              What are you working on?
            </h2>
            <p className="mt-2 text-[13.5px] text-tertiary">
              Ask a question, paste some code, or attach a document to start.
            </p>

            <ul className="mx-auto mt-7 grid max-w-xl gap-2 sm:grid-cols-2">
              {SUGGESTIONS.map((suggestion) => (
                <li key={suggestion}>
                  <button
                    type="button"
                    disabled={!anyModelAvailable}
                    onClick={() => send(suggestion)}
                    className={cn(
                      'h-full w-full rounded-xl border border-line bg-surface px-3.5 py-3 text-left',
                      'text-[12.5px] leading-relaxed text-secondary transition-colors',
                      'hover:border-line-strong hover:bg-surface-hover hover:text-primary',
                      'disabled:pointer-events-none disabled:opacity-50',
                    )}
                  >
                    {suggestion}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <MessageList
          messages={messages}
          user={user}
          models={models}
          showUsage={settings?.showTokenUsage ?? true}
          onRegenerate={(messageId) =>
            conversationId && void chat.regenerate(messageId, conversationId, effectiveModelId ?? undefined)
          }
          onContinue={(messageId) => conversationId && void chat.continueResponse(messageId, conversationId)}
          onEdit={(messageId, text) => conversationId && void chat.editMessage(messageId, text, conversationId)}
        />
      )}

      {/* A stream-level failure that never became a message row. */}
      {phase === 'error' && streamError && !streamMessageId ? (
        <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
          <div
            role="alert"
            className="mb-2 flex items-start gap-2.5 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-3"
          >
            <AlertTriangle className="mt-px size-4 shrink-0 text-danger" aria-hidden />
            <p className="text-[13px] text-primary">{streamError.message}</p>
          </div>
        </div>
      ) : null}

      {substitutedModel ? (
        <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
          <div
            role="status"
            className="mb-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-[12px] leading-relaxed text-tertiary"
          >
            This conversation last used{' '}
            <span className="font-medium text-secondary">{substitutedModel.displayName}</span>, which
            is unavailable ({substitutedModel.unavailableReason}). New messages will use the model
            selected above.
          </div>
        </div>
      ) : null}

      {!anyModelAvailable && !modelsLoading ? (
        <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
          <div
            role="status"
            className="mb-2 flex items-start gap-2.5 rounded-lg border border-warning/35 bg-warning/8 px-3.5 py-3"
          >
            <AlertTriangle className="mt-px size-4 shrink-0 text-warning" aria-hidden />
            <p className="text-[12.5px] leading-relaxed text-secondary">
              No AI model is available. Add <code className="font-mono">ANTHROPIC_API_KEY</code> or{' '}
              <code className="font-mono">OPENAI_API_KEY</code> to the server&apos;s{' '}
              <code className="font-mono">.env</code> and restart it.
            </p>
          </div>
        </div>
      ) : null}

      <Composer
        onSend={send}
        onStop={() => void chat.stop()}
        isStreaming={isStreaming}
        disabled={!anyModelAvailable || attachments.isUploading}
        disabledReason={
          !anyModelAvailable
            ? 'No model available — add a provider API key to continue'
            : attachments.isUploading
              ? 'Uploading files…'
              : undefined
        }
        sendOnEnter={settings?.sendOnEnter ?? true}
        models={models}
        selectedModelId={effectiveModelId}
        onSelectModel={setSelectedModelId}
        attachments={attachments.attachments}
        pendingUploads={attachments.pending}
        onAttach={(files) => void attachments.add(files)}
        onRemoveAttachment={attachments.remove}
        accept={attachments.accept}
        autoFocus={!conversationId}
      />
    </div>
  );
}
