/**
 * Wire types for the Atlas API.
 *
 * These mirror the server's serialisers. They are hand-maintained rather than
 * generated because the surface is small and stable; if it grows, generate them
 * from the server's Zod schemas rather than letting the two drift.
 */

export interface ApiEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: { field: string; message: string }[];
    retryable?: boolean;
    requestId?: string;
  };
}

export type UserRole = 'USER' | 'ADMIN';
export type AvatarColor = 'indigo' | 'violet' | 'emerald' | 'amber' | 'rose' | 'sky' | 'slate';

export interface User {
  id: string;
  email: string;
  name: string;
  avatarColor: AvatarColor;
  role: UserRole;
  createdAt: string;
}

export type ModelTier = 'FAST' | 'BALANCED' | 'ADVANCED';

export interface Model {
  id: string;
  providerId: string;
  providerDisplayName: string;
  displayName: string;
  description: string;
  tier: ModelTier;
  contextWindow: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  supportsStreaming: boolean;
  supportsTools: boolean;
  supportsReasoning: boolean;
  inputCostPerMTok: number | null;
  outputCostPerMTok: number | null;
  sortOrder: number;
  isDefault?: boolean;
  available: boolean;
  unavailableReason?: string;
}

export type ConversationStatus = 'ACTIVE' | 'ARCHIVED';

export interface Conversation {
  id: string;
  title: string;
  titleIsCustom: boolean;
  status: ConversationStatus;
  pinned: boolean;
  modelId: string | null;
  projectId: string | null;
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
  systemPrompt?: string | null;
}

export type MessageRole = 'USER' | 'ASSISTANT' | 'SYSTEM';
export type MessageStatus = 'PENDING' | 'STREAMING' | 'COMPLETE' | 'ERROR' | 'CANCELLED';
export type MessagePartType = 'TEXT' | 'REASONING' | 'IMAGE' | 'FILE' | 'TOOL_CALL' | 'TOOL_RESULT';

export type AttachmentKind = 'IMAGE' | 'DOCUMENT' | 'TEXT' | 'DATA' | 'OTHER';
export type AttachmentStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';

export interface Attachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  status: AttachmentStatus;
  pageCount: number | null;
  hasText: boolean;
  error: string | null;
  createdAt: string;
}

export interface MessagePart {
  id: string;
  type: MessagePartType;
  position: number;
  text: string | null;
  metadata: unknown;
  attachment: Attachment | null;
}

export interface Message {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: MessageRole;
  status: MessageStatus;
  sequence: number;
  modelId: string | null;
  finishReason: string | null;
  error: { code: string; message: string } | null;
  latencyMs: number | null;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
  parts: MessagePart[];
  attachments: Attachment[];
}

export interface PageInfo {
  hasMore: boolean;
  nextCursor: string | null;
}

export interface SearchHit {
  conversationId: string;
  title: string;
  pinned: boolean;
  status: ConversationStatus;
  lastMessageAt: string | null;
  matchType: 'title' | 'message';
  messageId: string | null;
  snippet: string | null;
  score: number;
}

export type ThemePreference = 'LIGHT' | 'DARK' | 'SYSTEM';

export interface Settings {
  theme: ThemePreference;
  defaultModelId: string | null;
  systemPrompt: string | null;
  temperature: number | null;
  sendOnEnter: boolean;
  showTokenUsage: boolean;
  reducedMotion: boolean;
}

export interface Project {
  id: string;
  name: string;
  color: string;
  systemPrompt: string | null;
  conversationCount: number;
  createdAt: string;
}

export interface UsageSummary {
  windowDays: number;
  totals: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    unreportedRequests: number;
  };
  byModel: {
    modelId: string;
    displayName: string;
    providerId: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  }[];
  daily: { date: string; requests: number; totalTokens: number }[];
}

export interface UploadCapabilities {
  maxBytes: number;
  maxPerMessage: number;
  types: { mimeType: string; extensions: string[]; label: string; kind: AttachmentKind }[];
}

export interface GuestStatus {
  enabled: boolean;
  /** True once a session exists — i.e. after the visitor's first message. */
  active: boolean;
  limit: number;
  used: number;
  remaining: number;
  exhausted: boolean;
  expiresAt: string | null;
  modelId: string | null;
  modelName: string | null;
  maxConversations: number;
  /** Present for a signed-in user holding a guest session. */
  pendingMigration?: PendingMigration | null;
}

export interface PendingMigration {
  conversations: number;
  messages: number;
}

export interface MigrationSummary {
  migrated: boolean;
  alreadyMigrated: boolean;
  conversations: number;
  messages: number;
  attachments?: number;
}

export interface SessionInfo {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  lastUsedAt: string;
  createdAt: string;
  current: boolean;
}
