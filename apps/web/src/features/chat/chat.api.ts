import { api } from '@/lib/api';
import type { Conversation, Message, Model, Settings, UploadCapabilities, Attachment } from '@/types/api';

export interface StreamStartPayload {
  runId: string;
  conversation?: Conversation;
  userMessage?: Message | null;
  assistantMessage?: Message;
  messageId?: string;
  resumed?: boolean;
}

export interface StreamDonePayload {
  messageId: string;
  status: 'COMPLETE' | 'CANCELLED';
  finishReason: string;
  latencyMs: number;
}

export interface StreamErrorPayload {
  messageId: string;
  code: string;
  message: string;
  retryable: boolean;
  hasPartialText: boolean;
}

export interface StreamUsagePayload {
  inputTokens: number | null;
  outputTokens: number | null;
  reported: boolean;
}

export const chatApi = {
  models: () => api.get<Model[]>('/models'),
  settings: () => api.get<Settings>('/settings'),
  updateSettings: (input: Partial<Settings>) => api.patch<Settings>('/settings', input),

  cancelRun: (runId: string) => api.post<{ cancelled: boolean }>(`/chat/runs/${runId}/cancel`),

  message: (id: string) => api.get<Message>(`/messages/${id}`),
  deleteMessage: (id: string) => api.delete<void>(`/messages/${id}`),

  uploadCapabilities: () => api.get<UploadCapabilities>('/files/capabilities'),

  upload: (files: File[], conversationId?: string) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    if (conversationId) form.append('conversationId', conversationId);
    return api.upload<Attachment[]>('/files', form);
  },

  deleteFile: (id: string) => api.delete<void>(`/files/${id}`),
};
