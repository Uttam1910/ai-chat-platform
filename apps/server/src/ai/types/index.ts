/**
 * Provider-neutral AI contracts.
 *
 * Nothing in this file references a vendor. `ChatService` speaks only these
 * types, which is what allows a new provider to be added by implementing one
 * interface instead of touching the chat pipeline.
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ImageContent {
  type: 'image';
  mimeType: string;
  /** Base64-encoded bytes, without a data: prefix. */
  data: string;
}

export type ChatContent = TextContent | ImageContent;

export interface ChatMessage {
  role: ChatRole;
  content: ChatContent[];
}

export type ModelTier = 'FAST' | 'BALANCED' | 'ADVANCED';

/**
 * The server-owned description of a model. A request never carries anything
 * from this record; the browser sends an id and the server resolves it here.
 */
export interface ModelDescriptor {
  id: string;
  providerId: string;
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
}

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  /**
   * False when the provider returned no usage information. Callers must not
   * substitute zero — an unreported count and a genuine zero are different
   * facts, and billing depends on telling them apart.
   */
  reported: boolean;
}

export const UNREPORTED_USAGE: TokenUsage = {
  inputTokens: null,
  outputTokens: null,
  cachedTokens: null,
  reported: false,
};

export type FinishReason = 'stop' | 'length' | 'content_filter' | 'tool_use' | 'cancelled' | 'error';

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; finishReason: FinishReason };

export interface ChatRequest {
  model: ModelDescriptor;
  system?: string;
  messages: ChatMessage[];
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
  usage: TokenUsage;
  finishReason: FinishReason;
}

export interface EmbeddingResult {
  vectors: number[][];
  model: string;
  dimensions: number;
  usage: TokenUsage;
}

/**
 * Implemented once per vendor.
 *
 * `stream` is the primary path; `generate` exists for short internal jobs
 * (title generation) where streaming adds nothing.
 */
export interface AIProvider {
  readonly id: string;
  readonly displayName: string;

  /** True when credentials are present. Never reveals the credential itself. */
  isConfigured(): boolean;

  /** The models this provider can serve, independent of database state. */
  listModels(): ModelDescriptor[];

  stream(request: ChatRequest): AsyncIterable<StreamEvent>;

  generate(request: ChatRequest): Promise<GenerateResult>;
}

/** Optional capability — providers that can produce embeddings for retrieval. */
export interface EmbeddingProvider {
  readonly id: string;
  isConfigured(): boolean;
  embed(texts: string[], model: string): Promise<EmbeddingResult>;
}

export function supportsEmbeddings(
  provider: AIProvider | EmbeddingProvider,
): provider is AIProvider & EmbeddingProvider {
  return typeof (provider as EmbeddingProvider).embed === 'function';
}
