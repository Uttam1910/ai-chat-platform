import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  shortcut?: string;
}

/**
 * Tooltips are supplementary only.
 *
 * Every control that carries one also carries an accessible name of its own, so
 * nothing is lost to a user who never sees a hover state.
 */
export function Tooltip({ content, children, side = 'top', shortcut }: TooltipProps) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className={cn(
            'z-50 flex items-center gap-2 rounded-lg bg-solid px-2.5 py-1.5',
            'text-[12px] font-medium text-solid-text shadow-overlay',
            'data-[state=delayed-open]:animate-[fade-in_120ms_ease-out]',
          )}
        >
          {content}
          {shortcut ? (
            <kbd className="rounded border border-white/20 px-1 font-sans text-[10.5px] opacity-70">
              {shortcut}
            </kbd>
          ) : null}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
