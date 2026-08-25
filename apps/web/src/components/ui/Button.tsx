import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The one button.
 *
 * Variants are named for their role, not their colour, so a theme change never
 * requires renaming call sites. Every variant shares the same focus treatment
 * and disabled behaviour.
 */

type Variant = 'primary' | 'secondary' | 'ghost' | 'subtle' | 'danger' | 'accent';
type Size = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-solid text-solid-text hover:bg-solid-hover active:scale-[0.985] shadow-subtle',
  accent: 'bg-accent text-accent-text hover:bg-accent-hover active:scale-[0.985] shadow-subtle',
  secondary:
    'bg-surface text-primary border border-line hover:bg-surface-hover hover:border-line-strong',
  ghost: 'text-secondary hover:bg-surface-hover hover:text-primary',
  subtle: 'bg-surface-hover text-primary hover:bg-surface-active',
  danger: 'bg-danger text-white hover:opacity-90 active:scale-[0.985]',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-md',
  md: 'h-9 px-3.5 text-sm gap-2 rounded-lg',
  lg: 'h-11 px-5 text-[15px] gap-2 rounded-lg',
  icon: 'h-9 w-9 rounded-lg',
  'icon-sm': 'h-7 w-7 rounded-md',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'secondary', size = 'md', loading, asChild, children, disabled, ...props },
  ref,
) {
  const Component = asChild ? Slot : 'button';

  return (
    <Component
      ref={ref}
      // A loading button stays focusable but is not activatable, so a screen
      // reader user is not thrown out of the control mid-action.
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium',
        'transition-[background-color,border-color,color,transform,opacity] duration-150',
        'disabled:pointer-events-none disabled:opacity-45',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    >
      {loading ? (
        <>
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {size !== 'icon' && size !== 'icon-sm' ? children : null}
        </>
      ) : (
        children
      )}
    </Component>
  );
});
