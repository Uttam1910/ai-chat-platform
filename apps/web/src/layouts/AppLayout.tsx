import { useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { Menu as MenuIcon } from 'lucide-react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui';
import { Sidebar, CollapsedSidebarRail } from '@/features/conversations/Sidebar';
import { SearchDialog } from '@/features/conversations/SearchDialog';
import { SettingsDialog } from '@/features/settings/SettingsDialog';
import type { User } from '@/types/api';

/**
 * Application shell.
 *
 * The sidebar is a genuinely different component per breakpoint rather than a
 * shrunken desktop one: a pinned, collapsible column at ≥768px, and a modal
 * drawer below that — with a focus trap and a scrim, because on a phone it
 * covers the content it would otherwise sit beside.
 */

interface AppLayoutProps {
  /** Null for an anonymous visitor; the sidebar renders its guest variant. */
  user: User | null;
}

export function AppLayout({ user }: AppLayoutProps) {
  const sidebarOpen = useUiStore((state) => state.sidebarOpen);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const mobileDrawerOpen = useUiStore((state) => state.mobileDrawerOpen);
  const setMobileDrawer = useUiStore((state) => state.setMobileDrawer);
  const setSearchOpen = useUiStore((state) => state.setSearchOpen);
  const navigate = useNavigate();

  // Global shortcuts. Bound at the document so they work wherever focus is,
  // but skipped while typing so they never eat a keystroke.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;

      if (event.key.toLowerCase() === 'k' && !event.shiftKey) {
        event.preventDefault();
        navigate('/');
      } else if (event.key === '/') {
        event.preventDefault();
        setSearchOpen(true);
      } else if (event.key.toLowerCase() === 'b' && !typing) {
        event.preventDefault();
        toggleSidebar();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, setSearchOpen, toggleSidebar]);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-canvas">
      <a
        href="#main-content"
        className="sr-focusable fixed left-4 top-4 z-[200] rounded-lg bg-solid px-3 py-2 text-[13px] font-medium text-solid-text"
      >
        Skip to conversation
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cn(
          'hidden shrink-0 md:block',
          sidebarOpen ? 'w-[16.5rem] border-r border-line' : 'w-14',
        )}
      >
        {sidebarOpen ? <Sidebar user={user} /> : <CollapsedSidebarRail />}
      </aside>

      {/* Mobile drawer */}
      <DialogPrimitive.Root open={mobileDrawerOpen} onOpenChange={setMobileDrawer}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 md:hidden data-[state=open]:animate-[fade-in_150ms_ease-out]" />
          <DialogPrimitive.Content
            className={cn(
              'fixed inset-y-0 left-0 z-50 w-[17rem] border-r border-line md:hidden',
              'data-[state=open]:animate-[slide-in_200ms_cubic-bezier(0.16,1,0.3,1)]',
              'shadow-overlay',
            )}
          >
            <VisuallyHidden>
              <DialogPrimitive.Title>Navigation</DialogPrimitive.Title>
            </VisuallyHidden>
            <Sidebar user={user} onNavigate={() => setMobileDrawer(false)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        <Outlet />
      </div>

      {user ? <SearchDialog /> : null}
      {/* Settings and search are account-only, so they are not even mounted
          for a guest — the surfaces simply do not exist for them. */}
      {user ? <SettingsDialog user={user} /> : null}
    </div>
  );
}

/** Header button that opens the drawer. Rendered by the page, shown on mobile. */
export function MobileMenuButton() {
  const setMobileDrawer = useUiStore((state) => state.setMobileDrawer);
  return (
    <Button
      variant="ghost"
      size="icon"
      className="md:hidden"
      onClick={() => setMobileDrawer(true)}
    >
      <MenuIcon className="size-[18px]" aria-hidden />
      <span className="sr-only">Open navigation</span>
    </Button>
  );
}
