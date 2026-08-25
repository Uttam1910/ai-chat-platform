import { useCallback, useRef, useState } from 'react';
import { Check, Copy, Pencil, RefreshCw, CornerDownRight } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/utils';

/**
 * The row of actions under a message.
 *
 * They are always in the DOM (never conditionally rendered on hover) so they
 * are reachable by keyboard and on touch; on a pointer device they fade in,
 * which keeps the reading surface calm without hiding functionality.
 */

interface ActionButtonProps {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}

function ActionButton({ label, icon: Icon, onClick, disabled, active }: ActionButtonProps) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={cn(
          'inline-flex size-7 items-center justify-center rounded-md text-tertiary',
          'transition-colors hover:bg-surface-hover hover:text-primary',
          'disabled:pointer-events-none disabled:opacity-40',
          active && 'text-success',
        )}
      >
        <Icon className="size-[15px]" aria-hidden />
        <span className="sr-only">{label}</span>
      </button>
    </Tooltip>
  );
}

interface MessageActionsProps {
  text: string;
  onRegenerate?: () => void;
  onEdit?: () => void;
  onContinue?: () => void;
  disabled?: boolean;
  className?: string;
}

export function MessageActions({
  text,
  onRegenerate,
  onEdit,
  onContinue,
  disabled,
  className,
}: MessageActionsProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Clipboard permission can be denied; nothing else to do. */
    }
  }, [text]);

  return (
    <div
      className={cn(
        'flex items-center gap-0.5 transition-opacity duration-150',
        // Visible on touch and on focus; fades in on hover for pointer users.
        'opacity-100 md:opacity-0 md:group-hover/message:opacity-100 md:focus-within:opacity-100',
        className,
      )}
    >
      <ActionButton
        label={copied ? 'Copied' : 'Copy'}
        icon={copied ? Check : Copy}
        onClick={copy}
        active={copied}
      />
      {onEdit ? <ActionButton label="Edit message" icon={Pencil} onClick={onEdit} disabled={disabled} /> : null}
      {onRegenerate ? (
        <ActionButton label="Regenerate" icon={RefreshCw} onClick={onRegenerate} disabled={disabled} />
      ) : null}
      {onContinue ? (
        <ActionButton label="Continue" icon={CornerDownRight} onClick={onContinue} disabled={disabled} />
      ) : null}
    </div>
  );
}
