import { api, requestWithMeta } from '@/lib/api';
import type { Conversation, Message, PageInfo, Project, SearchHit } from '@/types/api';

export const conversationApi = {
  list: (filter: 'all' | 'pinned' | 'archived' = 'all', cursor?: string) =>
    requestWithMeta<Conversation[]>(
      `/conversations?filter=${filter}&limit=40${cursor ? `&cursor=${cursor}` : ''}`,
    ).then((response) => ({
      items: response.data,
      pageInfo: (response.meta?.pageInfo as PageInfo) ?? { hasMore: false, nextCursor: null },
    })),

  get: (id: string) => api.get<Conversation>(`/conversations/${id}`),

  create: (input: { title?: string; modelId?: string; projectId?: string | null } = {}) =>
    api.post<Conversation>('/conversations', input),

  update: (
    id: string,
    input: Partial<{
      title: string;
      pinned: boolean;
      archived: boolean;
      modelId: string | null;
      systemPrompt: string | null;
      projectId: string | null;
    }>,
  ) => api.patch<Conversation>(`/conversations/${id}`, input),

  remove: (id: string) => api.delete<void>(`/conversations/${id}`),
  clear: (id: string) => api.post<void>(`/conversations/${id}/clear`),
  duplicate: (id: string) => api.post<Conversation>(`/conversations/${id}/duplicate`),

  messages: (id: string) =>
    requestWithMeta<Message[]>(`/conversations/${id}/messages?limit=100`).then((response) => ({
      items: response.data,
      pageInfo: (response.meta?.pageInfo as PageInfo) ?? { hasMore: false, nextCursor: null },
    })),

  /**
   * Export goes through a plain link rather than `fetch`, so the browser's own
   * download machinery handles the filename and the save dialog.
   */
  exportUrl: (id: string, format: 'markdown' | 'json') =>
    `/api/conversations/${id}/export?format=${format}`,

  search: (query: string) =>
    api.get<SearchHit[]>(`/search?q=${encodeURIComponent(query)}&limit=20`),
};

export const projectApi = {
  list: () => api.get<Project[]>('/projects'),
  create: (input: { name: string; color?: string; systemPrompt?: string | null }) =>
    api.post<Project>('/projects', input),
  update: (id: string, input: { name?: string; color?: string; systemPrompt?: string | null }) =>
    api.patch<Project>(`/projects/${id}`, input),
  remove: (id: string) => api.delete<void>(`/projects/${id}`),
};
