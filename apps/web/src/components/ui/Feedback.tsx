import type { LucideIcon } from 'lucide-react';
import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Loading, empty and error states — the three screens people forget to design. */

export function Spinner({ className }: { className?: string }) {
  return (
    <Loader2 className={cn('size-4 animate-spin text-tertiary', className)} aria-hidden />
  );
}

export function Skeleton({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={cn('animate-pulse rounded-md bg-surface-hover', className)}
      style={style}
      aria-hidden
    />
  );
}

/** Sidebar placeholder that matches the real list's rhythm, so nothing jumps. */
export function ConversationListSkeleton() {
  return (
    <div className="space-y-1 px-2 py-1" aria-hidden>
      {[72, 58, 84, 64, 76, 52].map((width, index) => (
        <div key={index} className="flex h-8 items-center px-2">
          <Skeleton className="h-3 rounded-full" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {Icon ? (
        <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-surface-hover">
          <Icon className="size-[18px] text-tertiary" aria-hidden />
        </div>
      ) : null}
      <p className="text-[13.5px] font-medium text-primary">{title}</p>
      {description ? (
        <p className="mt-1 max-w-xs text-[12.5px] leading-relaxed text-tertiary">{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  className?: string;
}

export function ErrorState({ title = 'Something went wrong', message, onRetry, className }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}
    >
      <p className="text-[13.5px] font-medium text-primary">{title}</p>
      <p className="mt-1 max-w-sm text-[12.5px] leading-relaxed text-tertiary">{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 text-[12.5px] font-medium text-accent hover:underline"
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}
