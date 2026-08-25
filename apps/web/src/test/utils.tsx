import type { ReactElement, ReactNode } from 'react';
import { render, type RenderOptions } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/Tooltip';
import type { Attachment, GuestStatus, Message, Model, User } from '@/types/api';

/** Renders a component inside the providers it needs, with retries disabled. */
export function renderWithProviders(ui: ReactElement, options?: RenderOptions) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  return { queryClient, ...render(ui, { wrapper: Wrapper, ...options }) };
}

export const testUser: User = {
  id: 'user-1',
  email: 'dev@atlas.test',
  name: 'Dev User',
  avatarColor: 'indigo',
  role: 'USER',
  createdAt: new Date().toISOString(),
};

export const testModel: Model = {
  id: 'local-echo',
  providerId: 'dev',
  providerDisplayName: 'Local',
  displayName: 'Local echo',
  description: 'Offline stand-in.',
  tier: 'FAST',
  contextWindow: 32_000,
  maxOutputTokens: 4_096,
  supportsVision: false,
  supportsStreaming: true,
  supportsTools: false,
  supportsReasoning: false,
  inputCostPerMTok: 0,
  outputCostPerMTok: 0,
  sortOrder: 1,
  available: true,
};

export const unavailableModel: Model = {
  ...testModel,
  id: 'claude-opus-5',
  providerId: 'anthropic',
  providerDisplayName: 'Anthropic',
  displayName: 'Claude Opus 5',
  tier: 'ADVANCED',
  available: false,
  unavailableReason: 'No API key is configured for this provider.',
};

let sequence = 0;

export function makeMessage(overrides: Partial<Message> = {}): Message {
  sequence += 1;
  return {
    id: `message-${sequence}`,
    conversationId: 'conversation-1',
    parentId: null,
    role: 'ASSISTANT',
    status: 'COMPLETE',
    sequence,
    modelId: testModel.id,
    finishReason: 'stop',
    error: null,
    latencyMs: 1200,
    usage: { inputTokens: 10, outputTokens: 40 },
    editedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    parts: [],
    attachments: [],
    ...overrides,
  };
}

export function withText(message: Message, text: string): Message {
  return {
    ...message,
    parts: [{ id: `${message.id}-part`, type: 'TEXT', position: 0, text, metadata: null, attachment: null }],
  };
}

export const guestStatus: GuestStatus = {
  enabled: true,
  active: true,
  limit: 10,
  used: 3,
  remaining: 7,
  exhausted: false,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  modelId: 'local-echo',
  modelName: 'Local echo',
  maxConversations: 5,
};

export function makeGuestStatus(overrides: Partial<GuestStatus> = {}): GuestStatus {
  return { ...guestStatus, ...overrides };
}

export function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 'attachment-1',
    filename: 'runbook.md',
    mimeType: 'text/markdown',
    sizeBytes: 2048,
    kind: 'TEXT',
    status: 'READY',
    pageCount: null,
    hasText: true,
    error: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}
