import { FileText, Image as ImageIcon, Table2, FileCode2, X, AlertCircle } from 'lucide-react';
import { Spinner } from '@/components/ui/Feedback';
import { cn, formatBytes } from '@/lib/utils';
import type { Attachment, AttachmentKind } from '@/types/api';

const ICONS: Record<AttachmentKind, React.ComponentType<{ className?: string }>> = {
  IMAGE: ImageIcon,
  DOCUMENT: FileText,
  TEXT: FileText,
  DATA: Table2,
  OTHER: FileCode2,
};

interface AttachmentChipProps {
  attachment: Attachment;
  onRemove?: () => void;
  uploading?: boolean;
}

/** Compact file card, used both in the composer tray and under a sent message. */
export function AttachmentChip({ attachment, onRemove, uploading }: AttachmentChipProps) {
  const Icon = ICONS[attachment.kind] ?? FileCode2;
  const failed = attachment.status === 'FAILED';

  return (
    <div
      className={cn(
        'group/chip flex max-w-[15rem] items-center gap-2.5 rounded-lg border px-2.5 py-2',
        failed ? 'border-danger/35 bg-danger-soft' : 'border-line bg-surface',
      )}
    >
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md',
          failed ? 'bg-danger/10' : 'bg-surface-hover',
        )}
      >
        {uploading ? (
          <Spinner className="size-3.5" />
        ) : failed ? (
          <AlertCircle className="size-3.5 text-danger" aria-hidden />
        ) : (
          <Icon className="size-3.5 text-tertiary" aria-hidden />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-medium leading-tight text-primary">
          {attachment.filename}
        </span>
        <span className={cn('block truncate text-[11px] leading-tight', failed ? 'text-danger' : 'text-quaternary')}>
          {failed
            ? (attachment.error ?? 'Could not be read')
            : uploading
              ? 'Uploading…'
              : [formatBytes(attachment.sizeBytes), attachment.pageCount ? `${attachment.pageCount} pages` : null]
                  .filter(Boolean)
                  .join(' · ')}
        </span>
      </span>

      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          className="rounded p-0.5 text-quaternary transition-colors hover:bg-surface-active hover:text-primary"
        >
          <X className="size-3.5" aria-hidden />
          <span className="sr-only">Remove {attachment.filename}</span>
        </button>
      ) : null}
    </div>
  );
}
