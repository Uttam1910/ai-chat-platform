import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import type { GuestStatus } from '@/types/api';

/**
 * Remaining free messages.
 *
 * Deliberately quiet. It sits with the composer hint rather than above the
 * conversation, uses the same muted type as everything else there, and only
 * takes on colour once the allowance is genuinely nearly gone. A counter that
 * shouts from the first message reads as a countdown to a paywall; this should
 * read as a fact about the session.
 */

interface GuestUsageIndicatorProps {
  status: GuestStatus;
  onCreateAccount: () => void;
  className?: string;
}

export function GuestUsageIndicator({
  status,
  onCreateAccount,
  className,
}: GuestUsageIndicatorProps) {
  if (!status.enabled) return null;

  const { remaining, limit, exhausted } = status;
  // Warn only in the last stretch, and never for a generous allowance.
  const lowWater = Math.max(1, Math.min(2, Math.floor(limit / 4)));
  const isLow = !exhausted && remaining <= lowWater;

  if (exhausted) {
    return (
      <p className={cn('text-[11px] text-danger', className)} role="status">
        You&apos;ve reached the guest limit.{' '}
        <button
          type="button"
          onClick={onCreateAccount}
          className="font-medium underline underline-offset-2 hover:no-underline"
        >
          Create a free account
        </button>{' '}
        to keep going.
      </p>
    );
  }

  return (
    <p className={cn('text-[11px]', isLow ? 'text-warning' : 'text-quaternary', className)} role="status">
      {remaining} free {remaining === 1 ? 'message' : 'messages'} remaining ·{' '}
      <Link to="/register" className="underline underline-offset-2 hover:no-underline">
        Create a free account
      </Link>{' '}
      for unlimited chats
    </p>
  );
}
