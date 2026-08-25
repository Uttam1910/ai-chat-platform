import { create } from 'zustand';
import type { ThemePreference } from '@/types/api';

/**
 * Theme.
 *
 * The preference is stored locally so it applies before React mounts (see the
 * inline script in index.html) and is mirrored to the server so it follows the
 * user to another device. Local write first, server write second — the UI must
 * never wait on a round-trip to change appearance.
 */

const STORAGE_KEY = 'atlas.theme';

function readStored(): ThemePreference {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'LIGHT' || value === 'DARK' || value === 'SYSTEM') return value;
  } catch {
    // Private browsing can throw on access; the default is correct there.
  }
  return 'SYSTEM';
}

function resolve(preference: ThemePreference): 'light' | 'dark' {
  if (preference === 'SYSTEM') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return preference === 'DARK' ? 'dark' : 'light';
}

function apply(preference: ThemePreference): 'light' | 'dark' {
  const resolved = resolve(preference);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  document.documentElement.style.colorScheme = resolved;
  return resolved;
}

interface ThemeStore {
  preference: ThemePreference;
  resolved: 'light' | 'dark';
  setPreference: (preference: ThemePreference) => void;
  /** Adopts the server's stored value without echoing it back. */
  hydrate: (preference: ThemePreference) => void;
}

export const useThemeStore = create<ThemeStore>((set) => ({
  preference: readStored(),
  resolved: resolve(readStored()),
  setPreference: (preference) => {
    try {
      localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      /* Non-fatal: the theme still applies for this session. */
    }
    set({ preference, resolved: apply(preference) });
  },
  hydrate: (preference) => {
    try {
      localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      /* Non-fatal. */
    }
    set({ preference, resolved: apply(preference) });
  },
}));

/** Keeps "System" honest when the OS switches while the app is open. */
export function watchSystemTheme(): () => void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    const { preference } = useThemeStore.getState();
    if (preference === 'SYSTEM') {
      useThemeStore.setState({ resolved: apply('SYSTEM') });
    }
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
