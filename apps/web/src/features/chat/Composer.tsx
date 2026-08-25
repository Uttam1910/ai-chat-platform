import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn, formatNumber } from '@/lib/utils';
import type { Attachment, Model } from '@/types/api';
import { AttachmentChip } from './AttachmentChip';
import { ModelSelector } from './ModelSelector';

/**
 * The message composer.
 *
 * Design decisions worth naming:
 *  - The textarea grows with its content up to a ceiling, then scrolls. A fixed
 *    single line makes reviewing a long prompt impossible; unbounded growth
 *    eats the conversation.
 *  - Enter sends and Shift+Enter inserts a newline — but that is a *setting*,
 *    because the opposite is right for people who write long prompts.
 *  - While streaming, Send becomes Stop in the same position. Moving the
 *    control would mean aiming twice.
 */

const MAX_HEIGHT_PX = 216;
/** Roughly where a prompt starts being worth warning about. */
const LONG_PROMPT_CHARS = 12_000;

interface ComposerProps {
  onSend: (text: string) => void;
  onStop: () => void;
  isStreaming: boolean;
  disabled?: boolean;
  disabledReason?: string;
  sendOnEnter: boolean;
  models: Model[];
  selectedModelId: string | null;
  onSelectModel: (modelId: string) => void;
  attachments: Attachment[];
  pendingUploads: { id: string; filename: string; sizeBytes: number }[];
  onAttach: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  accept: string;
  autoFocus?: boolean;
  /** Guests get no attachments and no model picker — the server pins both. */
  isGuest?: boolean;
  /** Extra hint rendered beneath the composer (the guest allowance). */
  footer?: React.ReactNode;
}

export function Composer({
  onSend,
  onStop,
  isStreaming,
  disabled,
  disabledReason,
  sendOnEnter,
  models,
  selectedModelId,
  onSelectModel,
  attachments,
  pendingUploads,
  onAttach,
  onRemoveAttachment,
  accept,
  autoFocus,
  isGuest = false,
  footer,
}: ComposerProps) {
  const [value, setValue] = useState('');
  const [dragging, setDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !disabled && !isStreaming;

  // A guest cannot attach files, so the drop zone is inert for them too —
  // an affordance that always fails is worse than no affordance.
  const acceptsFiles = !isGuest;

  const resize = useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT_PX ? 'auto' : 'hidden';
  }, []);

  useEffect(resize, [value, resize]);

  useEffect(() => {
    if (autoFocus && window.matchMedia('(min-width: 768px)').matches) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  const submit = useCallback(() => {
    if (!canSend) return;
    onSend(value.trim());
    setValue('');
    // Return focus so a fast typist can keep going without reaching for a mouse.
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [canSend, onSend, value]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // Cmd/Ctrl+Enter always sends, whichever way the Enter setting points.
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        submit();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && sendOnEnter) {
        // An IME composition must be allowed to finish first, or Enter would
        // send a half-typed Japanese or Chinese word.
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        submit();
      }
    },
    [sendOnEnter, submit],
  );

  const onPaste = useCallback(
    (event: React.ClipboardEvent) => {
      if (!acceptsFiles) return;
      const files = [...event.clipboardData.files];
      if (files.length > 0) {
        event.preventDefault();
        onAttach(files);
      }
    },
    [acceptsFiles, onAttach],
  );

  return (
    <div
      onDragEnter={(event) => {
        if (!acceptsFiles) return;
        event.preventDefault();
        dragCounter.current += 1;
        if (event.dataTransfer.types.includes('Files')) setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        event.preventDefault();
        dragCounter.current -= 1;
        // Counting enter/leave avoids flicker as the pointer crosses children.
        if (dragCounter.current <= 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!acceptsFiles) return;
        event.preventDefault();
        dragCounter.current = 0;
        setDragging(false);
        const files = [...event.dataTransfer.files];
        if (files.length > 0) onAttach(files);
      }}
      className="relative px-4 pb-4 pt-1 sm:px-6 sm:pb-5"
    >
      <div className="mx-auto w-full max-w-3xl">
        {attachments.length > 0 || pendingUploads.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                onRemove={() => onRemoveAttachment(attachment.id)}
              />
            ))}
            {pendingUploads.map((item) => (
              <AttachmentChip
                key={item.id}
                uploading
                attachment={{
                  id: item.id,
                  filename: item.filename,
                  mimeType: '',
                  sizeBytes: item.sizeBytes,
                  kind: 'OTHER',
                  status: 'PENDING',
                  pageCount: null,
                  hasText: false,
                  error: null,
                  createdAt: new Date().toISOString(),
                }}
              />
            ))}
          </div>
        ) : null}

        <div
          className={cn(
            'rounded-2xl border bg-surface shadow-raised transition-colors',
            dragging ? 'border-accent ring-2 ring-accent/25' : 'border-line',
            disabled && 'opacity-70',
          )}
        >
          <label htmlFor="composer-input" className="sr-only">
            Message
          </label>
          <textarea
            id="composer-input"
            ref={textareaRef}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            disabled={disabled}
            rows={1}
            placeholder={disabledReason ?? 'Ask anything…'}
            aria-describedby="composer-hint"
            className={cn(
              'block w-full resize-none bg-transparent px-4 pb-1 pt-3.5',
              'text-[15px] leading-relaxed text-primary placeholder:text-quaternary',
              'outline-none disabled:cursor-not-allowed',
            )}
          />

          <div className="flex items-center gap-1 px-2.5 pb-2.5 pt-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={accept}
              className="hidden"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                if (files.length > 0) onAttach(files);
                event.target.value = '';
              }}
            />

            {acceptsFiles ? (
            <Tooltip content="Attach files">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={disabled}
                className={cn(
                  'inline-flex size-8 items-center justify-center rounded-lg text-tertiary',
                  'transition-colors hover:bg-surface-hover hover:text-primary',
                  'disabled:pointer-events-none disabled:opacity-40',
                )}
              >
                <Paperclip className="size-[17px]" aria-hidden />
                <span className="sr-only">Attach files</span>
              </button>
            </Tooltip>
            ) : null}

            {isGuest ? null : (
              <ModelSelector
                models={models}
                selectedId={selectedModelId}
                onSelect={onSelectModel}
                disabled={isStreaming}
                compact
              />
            )}

            <div className="flex-1" />

            {value.length > LONG_PROMPT_CHARS ? (
              <span className="mr-1 text-[11px] tabular-nums text-quaternary">
                {formatNumber(value.length)} characters
              </span>
            ) : null}

            {isStreaming ? (
              <Tooltip content="Stop generating" shortcut="Esc">
                <button
                  type="button"
                  onClick={onStop}
                  className={cn(
                    'inline-flex size-8 items-center justify-center rounded-lg',
                    'bg-solid text-solid-text transition-opacity hover:opacity-85',
                  )}
                >
                  <Square className="size-3.5 fill-current" aria-hidden />
                  <span className="sr-only">Stop generating</span>
                </button>
              </Tooltip>
            ) : (
              <Tooltip content="Send" shortcut={sendOnEnter ? '↵' : '⌘↵'}>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!canSend}
                  className={cn(
                    'inline-flex size-8 items-center justify-center rounded-lg transition-all',
                    canSend
                      ? 'bg-solid text-solid-text hover:opacity-85 active:scale-95'
                      : 'bg-surface-hover text-quaternary',
                    'disabled:pointer-events-none',
                  )}
                >
                  <ArrowUp className="size-[17px]" aria-hidden />
                  <span className="sr-only">Send message</span>
                </button>
              </Tooltip>
            )}
          </div>
        </div>

        <div className="mt-2 space-y-1 text-center">
          {footer}
          <p id="composer-hint" className="text-[11px] text-quaternary">
            {sendOnEnter ? 'Enter to send · Shift+Enter for a new line' : '⌘/Ctrl+Enter to send'}
            {' · '}
            Responses can be inaccurate — check anything important.
          </p>
        </div>
      </div>

      {dragging ? (
        <div
          className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-canvas/85"
          aria-hidden
        >
          <p className="text-[13px] font-medium text-accent">Drop files to attach</p>
        </div>
      ) : null}
    </div>
  );
}
