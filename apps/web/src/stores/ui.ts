import { create } from 'zustand';

/**
 * Ephemeral UI state that several distant components need to agree on.
 *
 * Server data lives in TanStack Query, not here — this store holds only things
 * with no server representation.
 */

const SIDEBAR_KEY = 'atlas.sidebar';

function readSidebar(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== 'collapsed';
  } catch {
    return true;
  }
}

interface UiStore {
  /** Desktop: the sidebar is a pinned column that can be collapsed. */
  sidebarOpen: boolean;
  /** Mobile: the sidebar is an overlay drawer, tracked separately. */
  mobileDrawerOpen: boolean;
  searchOpen: boolean;
  settingsOpen: boolean;
  toggleSidebar: () => void;
  setMobileDrawer: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
}

export const useUiStore = create<UiStore>((set) => ({
  sidebarOpen: readSidebar(),
  mobileDrawerOpen: false,
  searchOpen: false,
  settingsOpen: false,
  toggleSidebar: () =>
    set((state) => {
      const next = !state.sidebarOpen;
      try {
        localStorage.setItem(SIDEBAR_KEY, next ? 'expanded' : 'collapsed');
      } catch {
        /* Non-fatal. */
      }
      return { sidebarOpen: next };
    }),
  setMobileDrawer: (open) => set({ mobileDrawerOpen: open }),
  setSearchOpen: (open) => set({ searchOpen: open }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),
}));
