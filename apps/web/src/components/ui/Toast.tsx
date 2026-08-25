import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToastStore, type Toast } from './toast-store';

/**
 * Toast presentation.
 *
 * Announced through a live region so a screen reader hears them without being
 * interrupted mid-sentence; errors use `assertive`, because they usually mean
 * the action the user just took did not happen.
 */

const ICONS = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
} as const;

const ICON_COLOR = {
  info: 'text-tertiary',
  success: 'text-success',
  error: 'text-danger',
} as const;

function ToastCard({ toast: item }: { toast: Toast }) {
  const dismiss = useToastStore((state) => state.dismiss);
  const Icon = ICONS[item.variant];

  useEffect(() => {
    const timer = setTimeout(() => dismiss(item.id), item.duration);
    return () => clearTimeout(timer);
  }, [item.id, item.duration, dismiss]);

  return (
    <div
      className={cn(
        'pointer-events-auto flex w-full items-start gap-3 rounded-xl border border-line',
        'bg-overlay p-3.5 shadow-overlay animate-[slide-up_200ms_cubic-bezier(0.16,1,0.3,1)]',
      )}
    >
      <Icon className={cn('mt-px size-[18px] shrink-0', ICON_COLOR[item.variant])} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug text-primary">{item.title}</p>
        {item.description ? (
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-tertiary">{item.description}</p>
        ) : null}
        {item.action ? (
          <button
            type="button"
            onClick={() => {
              item.action?.onClick();
              dismiss(item.id);
            }}
            className="mt-2 text-[12.5px] font-medium text-accent hover:underline"
          >
            {item.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => dismiss(item.id)}
        className="rounded-md p-1 text-quaternary transition-colors hover:bg-surface-hover hover:text-secondary"
      >
        <X className="size-3.5" aria-hidden />
        <span className="sr-only">Dismiss notification</span>
      </button>
    </div>
  );
}

export function Toaster() {
  const toasts = useToastStore((state) => state.toasts);
  const hasError = toasts.some((item) => item.variant === 'error');

  return (
    <div
      role="region"
      aria-label="Notifications"
      aria-live={hasError ? 'assertive' : 'polite'}
      className={cn(
        'pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(24rem,calc(100vw-2rem))]',
        'flex-col gap-2',
      )}
    >
      {toasts.map((item) => (
        <ToastCard key={item.id} toast={item} />
      ))}
    </div>
  );
}
