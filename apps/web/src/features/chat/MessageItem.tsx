import { memo, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, RotateCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Avatar } from '@/components/ui/Avatar';
import { cn, formatNumber } from '@/lib/utils';
import type { Message, Model, User } from '@/types/api';
import { Markdown } from './Markdown';
import { MessageActions } from './MessageActions';
import { AttachmentChip } from './AttachmentChip';

/**
 * One turn in the conversation.
 *
 * User and assistant turns are visually distinct without either being boxed in
 * a card: the user's message sits in a tinted bubble aligned right, the
 * assistant's runs full width as plain prose. That keeps long answers
 * comfortable to read, which is what the page is actually for.
 */

interface MessageItemProps {
  message: Message;
  user: User;
  model?: Model;
  /** Live text while this message is being generated. */
  streamingText?: string;
  streamingReasoning?: string;
  isStreaming?: boolean;
  showUsage?: boolean;
  busy?: boolean;
  onRegenerate?: () => void;
  onContinue?: () => void;
  onEdit?: (text: string) => void;
  onRetry?: () => void;
}

function messageText(message: Message): string {
  return message.parts
    .filter((part) => part.type === 'TEXT' && part.text)
    .map((part) => part.text)
    .join('');
}

function reasoningText(message: Message): string {
  return message.parts
    .filter((part) => part.type === 'REASONING' && part.text)
    .map((part) => part.text)
    .join('');
}

function ReasoningPanel({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 -ml-1.5',
          'text-[12px] font-medium text-tertiary transition-colors hover:bg-surface-hover hover:text-secondary',
        )}
      >
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
        <Sparkles className="size-3.5" aria-hidden />
        {live ? 'Thinking…' : 'Thought process'}
      </button>
      {open ? (
        <div className="mt-2 border-l-2 border-line pl-3 text-[13px] leading-relaxed text-secondary">
          <Markdown content={text} streaming={live} />
        </div>
      ) : null}
    </div>
  );
}

function UserMessage({
  message,
  user,
  busy,
  onEdit,
}: Pick<MessageItemProps, 'message' | 'user' | 'busy'> & { onEdit?: (text: string) => void }) {
  const text = messageText(message);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) return;
    const element = textareaRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [editing]);

  if (editing) {
    return (
      <div className="flex justify-end">
        <div className="w-full max-w-[46rem] rounded-2xl border border-accent/40 bg-surface p-3 shadow-subtle">
          <label className="sr-only" htmlFor={`edit-${message.id}`}>
            Edit your message
          </label>
          <textarea
            id={`edit-${message.id}`}
            ref={textareaRef}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              event.target.style.height = 'auto';
              event.target.style.height = `${event.target.scrollHeight}px`;
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(false);
                setDraft(text);
              }
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (draft.trim()) onEdit?.(draft.trim());
                setEditing(false);
              }
            }}
            rows={1}
            className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-primary outline-none"
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(false);
                setDraft(text);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!draft.trim() || draft.trim() === text}
              onClick={() => {
                onEdit?.(draft.trim());
                setEditing(false);
              }}
            >
              Save &amp; resend
            </Button>
          </div>
          <p className="mt-1.5 text-right text-[11px] text-quaternary">
            Editing removes the replies that came after this message.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="group/message flex flex-col items-end gap-1.5">
      {message.attachments.length > 0 ? (
        <div className="flex max-w-[46rem] flex-wrap justify-end gap-2">
          {message.attachments.map((attachment) => (
            <AttachmentChip key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}

      {text ? (
        <div className="flex max-w-[46rem] items-start gap-3">
          <div
            className={cn(
              'rounded-2xl rounded-tr-md bg-surface-hover px-4 py-2.5',
              'text-[15px] leading-relaxed text-primary',
            )}
          >
            <p className="whitespace-pre-wrap break-words">{text}</p>
          </div>
          <Avatar name={user.name} color={user.avatarColor} className="mt-0.5" />
        </div>
      ) : null}

      <div className="flex items-center gap-2 pr-10">
        {message.editedAt ? <span className="text-[11px] text-quaternary">edited</span> : null}
        <MessageActions text={text} onEdit={() => setEditing(true)} disabled={busy} />
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  model,
  streamingText,
  streamingReasoning,
  isStreaming,
  showUsage,
  busy,
  onRegenerate,
  onContinue,
  onRetry,
}: MessageItemProps) {
  const stored = messageText(message);
  const text = isStreaming ? (streamingText ?? '') : stored;
  const reasoning = isStreaming ? (streamingReasoning ?? '') : reasoningText(message);

  const failed = message.status === 'ERROR';
  const cancelled = message.status === 'CANCELLED';
  const truncated = message.finishReason === 'length';
  const waiting = isStreaming && text.length === 0;

  return (
    <div className="group/message">
      <div className="mb-1.5 flex items-center gap-2">
        <span
          className={cn(
            'flex size-6 items-center justify-center rounded-md bg-solid text-solid-text',
            isStreaming && 'animate-pulse',
          )}
          aria-hidden
        >
          <span className="text-[10px] font-bold">A</span>
        </span>
        <span className="text-[12.5px] font-medium text-secondary">
          {model?.displayName ?? message.modelId ?? 'Assistant'}
        </span>
      </div>

      <div className="pl-8">
        {reasoning ? <ReasoningPanel text={reasoning} live={Boolean(isStreaming)} /> : null}

        {waiting ? (
          <div className="flex items-center gap-1.5 py-1" role="status" aria-label="Generating response">
            <span className="size-1.5 animate-bounce rounded-full bg-quaternary [animation-delay:-0.3s]" />
            <span className="size-1.5 animate-bounce rounded-full bg-quaternary [animation-delay:-0.15s]" />
            <span className="size-1.5 animate-bounce rounded-full bg-quaternary" />
          </div>
        ) : null}

        {text ? (
          <>
            <Markdown content={text} streaming={isStreaming} />
            {isStreaming ? (
              <span
                className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[0.18em] animate-[caret_1s_steps(2)_infinite] bg-accent"
                aria-hidden
              />
            ) : null}
          </>
        ) : null}

        {failed ? (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2.5 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-3"
          >
            <AlertTriangle className="mt-px size-4 shrink-0 text-danger" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-primary">
                {message.error?.message ?? 'This response could not be completed.'}
              </p>
              {stored ? (
                <p className="mt-0.5 text-[12px] text-secondary">
                  The partial answer above has been kept.
                </p>
              ) : null}
            </div>
            {onRetry ? (
              <Button size="sm" variant="secondary" onClick={onRetry} disabled={busy}>
                <RotateCw className="size-3.5" aria-hidden />
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}

        {cancelled ? (
          <p className="mt-2 text-[12.5px] italic text-tertiary">You stopped this response.</p>
        ) : null}

        {!isStreaming && !failed ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <MessageActions
              text={stored}
              onRegenerate={onRegenerate}
              onContinue={truncated || cancelled ? onContinue : undefined}
              disabled={busy}
            />

            {truncated ? (
              <span className="rounded-md bg-warning/12 px-1.5 py-0.5 text-[11px] font-medium text-warning">
                Hit the length limit
              </span>
            ) : null}

            {showUsage && message.usage?.outputTokens ? (
              <span className="text-[11px] tabular-nums text-quaternary">
                {formatNumber(message.usage.inputTokens ?? 0)} in ·{' '}
                {formatNumber(message.usage.outputTokens)} out
                {message.latencyMs ? ` · ${(message.latencyMs / 1000).toFixed(1)}s` : ''}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const MessageItem = memo(function MessageItem(props: MessageItemProps) {
  if (props.message.role === 'USER') {
    return (
      <UserMessage
        message={props.message}
        user={props.user}
        busy={props.busy}
        onEdit={props.onEdit}
      />
    );
  }
  return <AssistantMessage {...props} />;
});
