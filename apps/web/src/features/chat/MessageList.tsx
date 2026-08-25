import { ArrowDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/Feedback';
import type { Message, Model, User } from '@/types/api';
import { MessageItem } from './MessageItem';
import { useAutoScroll } from './useAutoScroll';
import { selectIsStreaming, useStreamStore } from './streamStore';

interface MessageListProps {
  messages: Message[];
  user: User;
  models: Model[];
  showUsage: boolean;
  onRegenerate: (messageId: string) => void;
  onContinue: (messageId: string) => void;
  onEdit: (messageId: string, text: string) => void;
}

export function MessageListSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8" aria-hidden>
      <div className="flex justify-end">
        <Skeleton className="h-11 w-64 rounded-2xl" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-[92%]" />
        <Skeleton className="h-4 w-[78%]" />
      </div>
      <div className="flex justify-end">
        <Skeleton className="h-11 w-44 rounded-2xl" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-4 w-[88%]" />
        <Skeleton className="h-4 w-[95%]" />
      </div>
    </div>
  );
}

export function MessageList({
  messages,
  user,
  models,
  showUsage,
  onRegenerate,
  onContinue,
  onEdit,
}: MessageListProps) {
  // Subscribed here rather than in the page, so a token re-renders the
  // transcript and nothing else. Non-streaming messages are memoised, so the
  // only component that actually re-renders is the bubble being written.
  const stream = useStreamStore();
  const isStreaming = selectIsStreaming(stream);

  const { containerRef, showJump, scrollToBottom } = useAutoScroll<HTMLDivElement>([
    messages.length,
    stream.text.length,
    stream.reasoning.length,
  ]);

  const modelById = new Map(models.map((model) => [model.id, model]));
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'ASSISTANT')?.id;

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={containerRef}
        // A labelled log region: assistive tech can navigate to the transcript
        // directly, and new turns are announced without interrupting.
        role="log"
        aria-label="Conversation"
        aria-live="polite"
        aria-relevant="additions"
        className="h-full overflow-y-auto overscroll-contain"
        tabIndex={0}
      >
        <div className="mx-auto w-full max-w-3xl space-y-7 px-4 pb-10 pt-6 sm:px-6">
          {messages.map((message) => {
            const streamingThis = isStreaming && stream.messageId === message.id;
            const isLastAssistant = message.id === lastAssistantId;

            return (
              <MessageItem
                key={message.id}
                message={message}
                user={user}
                model={message.modelId ? modelById.get(message.modelId) : undefined}
                streamingText={streamingThis ? stream.text : undefined}
                streamingReasoning={streamingThis ? stream.reasoning : undefined}
                isStreaming={streamingThis}
                showUsage={showUsage}
                busy={isStreaming}
                onRegenerate={
                  message.role === 'ASSISTANT' && isLastAssistant
                    ? () => onRegenerate(message.id)
                    : undefined
                }
                onContinue={message.role === 'ASSISTANT' ? () => onContinue(message.id) : undefined}
                onEdit={message.role === 'USER' ? (text) => onEdit(message.id, text) : undefined}
                onRetry={message.status === 'ERROR' ? () => onRegenerate(message.id) : undefined}
              />
            );
          })}
        </div>
      </div>

      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-3 flex justify-center transition-all duration-200',
          showJump ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
        )}
      >
        <button
          type="button"
          onClick={() => scrollToBottom()}
          tabIndex={showJump ? 0 : -1}
          aria-hidden={!showJump}
          className={cn(
            'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-line',
            'bg-overlay px-3 py-1.5 text-[12.5px] font-medium text-secondary shadow-raised',
            'transition-colors hover:text-primary',
            !showJump && 'pointer-events-none',
          )}
        >
          <ArrowDown className="size-3.5" aria-hidden />
          Jump to latest
        </button>
      </div>
    </div>
  );
}
