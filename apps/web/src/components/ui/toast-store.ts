import { create } from 'zustand';

/**
 * Toast state and the imperative API used to raise one.
 *
 * Split from the `Toaster` component so the module exports no components —
 * React Fast Refresh cannot preserve state across edits in a file that mixes
 * components with other exports.
 */

export type ToastVariant = 'info' | 'success' | 'error';

export interface Toast {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  action?: { label: string; onClick: () => void };
  duration: number;
}

interface ToastStore {
  toasts: Toast[];
  push: (toast: Omit<Toast, 'id' | 'duration' | 'variant'> & Partial<Toast>) => string;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (input) => {
    const id = crypto.randomUUID();
    const toast: Toast = {
      id,
      title: input.title,
      description: input.description,
      variant: input.variant ?? 'info',
      action: input.action,
      // Errors linger: they usually need reading, and often a retry.
      duration: input.duration ?? (input.variant === 'error' ? 8000 : 4000),
    };
    set((state) => ({ toasts: [...state.toasts.slice(-3), toast] }));
    return id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (title: string, description?: string) => useToastStore.getState().push({ title, description, variant: 'info' }),
  success: (title: string, description?: string) =>
    useToastStore.getState().push({ title, description, variant: 'success' }),
  error: (title: string, description?: string, action?: Toast['action']) =>
    useToastStore.getState().push({ title, description, variant: 'error', action }),
  dismiss: (id: string) => useToastStore.getState().dismiss(id),
};

