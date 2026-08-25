import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { providerRegistry } from '../registry.js';
import type {
  ChatRequest,
  EmbeddingResult,
  GenerateResult,
  StreamEvent,
} from '../types/index.js';

/**
 * The seam between application code and providers.
 *
 * Chat orchestration talks to this service, never to a provider directly, so
 * cross-cutting behaviour (timing, structured logging, error normalisation)
 * lives in exactly one place.
 */

export async function* streamChat(request: ChatRequest): AsyncIterable<StreamEvent> {
  const provider = providerRegistry.get(request.model.providerId);
  if (!provider.isConfigured()) {
    throw new AppError('PROVIDER_UNAVAILABLE', `${provider.displayName} is not configured.`);
  }

  const startedAt = Date.now();
  const log = logger.child({ provider: provider.id, model: request.model.id });
  log.debug({ messages: request.messages.length }, 'ai stream started');

  try {
    for await (const event of provider.stream(request)) {
      yield event;
    }
    log.debug({ durationMs: Date.now() - startedAt }, 'ai stream finished');
  } catch (error) {
    log.warn(
      {
        durationMs: Date.now() - startedAt,
        errorCategory: error instanceof AppError ? error.code : 'UNKNOWN',
        err: error,
      },
      'ai stream failed',
    );
    throw error;
  }
}

export async function generate(request: ChatRequest): Promise<GenerateResult> {
  const provider = providerRegistry.get(request.model.providerId);
  if (!provider.isConfigured()) {
    throw new AppError('PROVIDER_UNAVAILABLE', `${provider.displayName} is not configured.`);
  }
  return provider.generate(request);
}

/**
 * Embeddings are optional. Returning `null` (rather than throwing) lets
 * retrieval fall back to Postgres full-text ranking when no embedding provider
 * is configured, so document Q&A still works without an OpenAI key.
 */
export async function embed(texts: string[]): Promise<EmbeddingResult | null> {
  if (env.EMBEDDING_PROVIDER === 'none' || texts.length === 0) return null;

  const provider = providerRegistry.embeddingProvider(env.EMBEDDING_PROVIDER);
  if (!provider) return null;

  try {
    return await provider.embed(texts, env.EMBEDDING_MODEL);
  } catch (error) {
    logger.warn({ err: error }, 'embedding request failed; retrieval will use text search');
    return null;
  }
}

export function isEmbeddingConfigured(): boolean {
  if (env.EMBEDDING_PROVIDER === 'none') return false;
  return providerRegistry.embeddingProvider(env.EMBEDDING_PROVIDER) !== null;
}
