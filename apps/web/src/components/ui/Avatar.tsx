import { cn } from '@/lib/utils';
import type { AvatarColor } from '@/types/api';

const COLORS: Record<AvatarColor, string> = {
  indigo: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
  violet: 'bg-violet-500/15 text-violet-600 dark:text-violet-300',
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  amber: 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  rose: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  sky: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  slate: 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function Avatar({
  name,
  color = 'indigo',
  size = 'md',
  className,
}: {
  name: string;
  color?: AvatarColor;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <span
      // Decorative: the name is always rendered as text beside it.
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold',
        size === 'sm' ? 'size-6 text-[10px]' : 'size-7 text-[11px]',
        COLORS[color] ?? COLORS.indigo,
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
