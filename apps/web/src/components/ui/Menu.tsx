import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Dropdown menu. Radix provides roving focus, typeahead and Escape handling. */

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;

export function MenuContent({
  className,
  align = 'start',
  sideOffset = 6,
  ...props
}: DropdownMenu.DropdownMenuContentProps) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 min-w-[11rem] overflow-hidden rounded-xl border border-line bg-overlay p-1',
          'shadow-overlay data-[state=open]:animate-[slide-up_140ms_cubic-bezier(0.16,1,0.3,1)]',
          className,
        )}
        {...props}
      />
    </DropdownMenu.Portal>
  );
}

export function MenuItem({
  className,
  destructive,
  ...props
}: DropdownMenu.DropdownMenuItemProps & { destructive?: boolean }) {
  return (
    <DropdownMenu.Item
      className={cn(
        'flex cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-[7px]',
        'text-[13px] text-secondary outline-none transition-colors',
        'data-[highlighted]:bg-surface-hover data-[highlighted]:text-primary',
        'data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        destructive && 'text-danger data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger',
        className,
      )}
      {...props}
    />
  );
}

export function MenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: DropdownMenu.DropdownMenuCheckboxItemProps) {
  return (
    <DropdownMenu.CheckboxItem
      checked={checked}
      className={cn(
        'flex cursor-default select-none items-center gap-2.5 rounded-lg py-[7px] pl-2.5 pr-8',
        'text-[13px] text-secondary outline-none transition-colors',
        'data-[highlighted]:bg-surface-hover data-[highlighted]:text-primary',
        className,
      )}
      {...props}
    >
      {children}
      <DropdownMenu.ItemIndicator className="absolute right-2.5">
        <Check className="size-3.5" aria-hidden />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.CheckboxItem>
  );
}

export function MenuSeparator({ className, ...props }: DropdownMenu.DropdownMenuSeparatorProps) {
  return <DropdownMenu.Separator className={cn('my-1 h-px bg-line', className)} {...props} />;
}

export function MenuLabel({ className, ...props }: DropdownMenu.DropdownMenuLabelProps) {
  return (
    <DropdownMenu.Label
      className={cn('px-2.5 py-1.5 text-[11px] font-medium uppercase tracking-wide text-quaternary', className)}
      {...props}
    />
  );
}
