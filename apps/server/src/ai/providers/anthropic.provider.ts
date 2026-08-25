import Anthropic from '@anthropic-ai/sdk';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import {
  UNREPORTED_USAGE,
  type AIProvider,
  type ChatMessage,
  type ChatRequest,
  type FinishReason,
  type GenerateResult,
  type ModelDescriptor,
  type StreamEvent,
  type TokenUsage,
} from '../types/index.js';

/**
 * Anthropic (Claude) provider.
 *
 * Notes that are easy to get wrong and are load-bearing here:
 *  - `budget_tokens` is rejected by the current Opus/Sonnet models; thinking is
 *    configured with `{type: 'adaptive'}` instead.
 *  - Thinking display defaults to "omitted", which streams empty reasoning
 *    text. `display: 'summarized'` is requested explicitly so the UI has
 *    something to render during the pause before the answer starts.
 *  - `system` is a top-level parameter, not a message.
 */

const MODELS: ModelDescriptor[] = [
  {
    id: 'claude-opus-5',
    providerId: 'anthropic',
    displayName: 'Claude Opus 5',
    description: 'Deepest reasoning. Best for hard analysis, long documents and code.',
    tier: 'ADVANCED',
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsReasoning: true,
    inputCostPerMTok: 5,
    outputCostPerMTok: 25,
    sortOrder: 10,
  },
  {
    id: 'claude-sonnet-5',
    providerId: 'anthropic',
    displayName: 'Claude Sonnet 5',
    description: 'Balanced quality and speed for everyday work.',
    tier: 'BALANCED',
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsReasoning: true,
    inputCostPerMTok: 2,
    outputCostPerMTok: 10,
    sortOrder: 20,
    isDefault: true,
  },
  {
    id: 'claude-haiku-4-5',
    providerId: 'anthropic',
    displayName: 'Claude Haiku 4.5',
    description: 'Fastest and cheapest. Good for quick questions and drafting.',
    tier: 'FAST',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsReasoning: false,
    inputCostPerMTok: 1,
    outputCostPerMTok: 5,
    sortOrder: 30,
  },
];

function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  return messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content.map((part): Anthropic.ContentBlockParam => {
        if (part.type === 'image') {
          return {
            type: 'image',
            source: {
              type: 'base64',
              media_type: part.mimeType as Anthropic.Base64ImageSource['media_type'],
              data: part.data,
            },
          };
        }
        return { type: 'text', text: part.text };
      }),
    }));
}

function mapFinishReason(stopReason: string | null | undefined): FinishReason {
  switch (stopReason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_use';
    case 'refusal':
      return 'content_filter';
    default:
      return 'stop';
  }
}

/** Translates vendor failures into the application's error taxonomy. */
function translateError(error: unknown): AppError {
  if (error instanceof Anthropic.AuthenticationError) {
    return new AppError('PROVIDER_UNAVAILABLE', 'The Claude provider is not configured correctly.', {
      cause: error,
    });
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new AppError('MODEL_UNAVAILABLE', 'This account does not have access to that model.', {
      cause: error,
    });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AppError('PROVIDER_RATE_LIMITED', 'Claude is rate limiting requests. Try again shortly.', {
      cause: error,
      retryable: true,
    });
  }
  if (error instanceof Anthropic.BadRequestError) {
    const message = String((error as { message?: unknown }).message ?? '');
    if (/prompt is too long|exceeds the maximum|context/i.test(message)) {
      return new AppError('CONTEXT_TOO_LARGE', 'This conversation is too long for the selected model.', {
        cause: error,
      });
    }
    return new AppError('PROVIDER_ERROR', 'Claude rejected the request.', { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AppError('PROVIDER_TIMEOUT', 'Claude took too long to respond.', {
      cause: error,
      retryable: true,
    });
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 502;
    if (status >= 500) {
      return new AppError('PROVIDER_ERROR', 'Claude is temporarily unavailable.', {
        cause: error,
        retryable: true,
      });
    }
    return new AppError('PROVIDER_ERROR', 'Claude could not complete the request.', { cause: error });
  }
  return new AppError('PROVIDER_ERROR', 'The AI provider failed unexpectedly.', { cause: error });
}

export class AnthropicProvider implements AIProvider {
  readonly id = 'anthropic';
  readonly displayName = 'Anthropic';

  #client: Anthropic | null = null;

  isConfigured(): boolean {
    return Boolean(env.ANTHROPIC_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  #getClient(): Anthropic {
    if (!this.isConfigured()) {
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        'Claude models are unavailable because no Anthropic API key is configured.',
      );
    }
    this.#client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2 });
    return this.#client;
  }

  #buildParams(request: ChatRequest): Omit<Anthropic.MessageCreateParamsNonStreaming, 'stream'> {
    const maxTokens = Math.min(
      request.maxOutputTokens ?? 16_000,
      request.model.maxOutputTokens,
    );

    const params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'stream'> = {
      model: request.model.id,
      max_tokens: maxTokens,
      messages: toAnthropicMessages(request.messages),
    };

    if (request.system) params.system = request.system;

    // Adaptive thinking, with a readable summary so the client can show
    // progress. `budget_tokens` is deliberately absent — current models 400 on it.
    if (request.model.supportsReasoning) {
      params.thinking = { type: 'adaptive', display: 'summarized' };
    } else if (typeof request.temperature === 'number') {
      // Sampling parameters are only accepted on models without adaptive thinking.
      params.temperature = request.temperature;
    }

    return params;
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const client = this.#getClient();
    const params = this.#buildParams(request);

    const usage: TokenUsage = { ...UNREPORTED_USAGE };
    let finishReason: FinishReason = 'stop';

    try {
      const stream = client.messages.stream(params, { signal: request.signal });

      for await (const event of stream) {
        switch (event.type) {
          case 'message_start': {
            const started = event.message.usage;
            if (started) {
              usage.inputTokens = started.input_tokens ?? null;
              usage.cachedTokens = started.cache_read_input_tokens ?? null;
              usage.reported = true;
            }
            break;
          }
          case 'content_block_delta': {
            if (event.delta.type === 'text_delta' && event.delta.text) {
              yield { type: 'text', text: event.delta.text };
            } else if (event.delta.type === 'thinking_delta' && event.delta.thinking) {
              yield { type: 'reasoning', text: event.delta.thinking };
            }
            break;
          }
          case 'message_delta': {
            if (event.delta.stop_reason) finishReason = mapFinishReason(event.delta.stop_reason);
            if (event.usage?.output_tokens != null) {
              usage.outputTokens = event.usage.output_tokens;
              usage.reported = true;
            }
            break;
          }
          default:
            break;
        }
      }

      yield { type: 'usage', usage };
      yield { type: 'finish', finishReason };
    } catch (error) {
      if (request.signal?.aborted) {
        yield { type: 'usage', usage };
        yield { type: 'finish', finishReason: 'cancelled' };
        return;
      }
      throw translateError(error);
    }
  }

  async generate(request: ChatRequest): Promise<GenerateResult> {
    const client = this.#getClient();
    const params = this.#buildParams(request);

    try {
      const response = await client.messages.create(params, { signal: request.signal });

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('');

      return {
        text,
        finishReason: mapFinishReason(response.stop_reason),
        usage: {
          inputTokens: response.usage?.input_tokens ?? null,
          outputTokens: response.usage?.output_tokens ?? null,
          cachedTokens: response.usage?.cache_read_input_tokens ?? null,
          reported: Boolean(response.usage),
        },
      };
    } catch (error) {
      throw translateError(error);
    }
  }
}
