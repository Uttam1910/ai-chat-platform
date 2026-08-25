import { create } from 'zustand';

/**
 * Live generation state.
 *
 * Kept in a store rather than component state because three distant places need
 * it at once: the message list (to render the growing answer), the composer (to
 * swap Send for Stop) and the header (to show activity). Passing it down would
 * mean re-rendering the whole page on every token.
 */

export type StreamPhase = 'idle' | 'connecting' | 'streaming' | 'error';

export interface StreamError {
  code: string;
  message: string;
  retryable: boolean;
  hasPartialText: boolean;
}

export interface StreamState {
  runId: string | null;
  conversationId: string | null;
  messageId: string | null;
  text: string;
  reasoning: string;
  phase: StreamPhase;
  error: StreamError | null;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  startedAt: number | null;
}

const IDLE: StreamState = {
  runId: null,
  conversationId: null,
  messageId: null,
  text: '',
  reasoning: '',
  phase: 'idle',
  error: null,
  usage: null,
  startedAt: null,
};

interface StreamStore extends StreamState {
  begin: (input: { conversationId: string; messageId: string; runId: string }) => void;
  connecting: (conversationId?: string | null) => void;
  appendText: (text: string) => void;
  appendReasoning: (text: string) => void;
  setUsage: (usage: StreamState['usage']) => void;
  fail: (error: StreamError, messageId?: string) => void;
  reset: () => void;
}

export const useStreamStore = create<StreamStore>((set) => ({
  ...IDLE,
  begin: ({ conversationId, messageId, runId }) =>
    set({
      ...IDLE,
      runId,
      conversationId,
      messageId,
      phase: 'streaming',
      startedAt: Date.now(),
    }),
  connecting: (conversationId) =>
    set({ ...IDLE, conversationId: conversationId ?? null, phase: 'connecting', startedAt: Date.now() }),
  // Concatenation on every token is the hot path; a plain string append is the
  // cheapest thing available and React re-renders only the streaming bubble.
  appendText: (text) => set((state) => ({ text: state.text + text })),
  appendReasoning: (text) => set((state) => ({ reasoning: state.reasoning + text })),
  setUsage: (usage) => set({ usage }),
  fail: (error, messageId) =>
    set((state) => ({ phase: 'error', error, messageId: messageId ?? state.messageId })),
  reset: () => set({ ...IDLE }),
}));

/** True while a request is in flight or tokens are arriving. */
export function selectIsStreaming(state: StreamState): boolean {
  return state.phase === 'connecting' || state.phase === 'streaming';
}
