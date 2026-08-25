import OpenAI from 'openai';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import {
  UNREPORTED_USAGE,
  type AIProvider,
  type ChatMessage,
  type ChatRequest,
  type EmbeddingProvider,
  type EmbeddingResult,
  type FinishReason,
  type GenerateResult,
  type ModelDescriptor,
  type StreamEvent,
  type TokenUsage,
} from '../types/index.js';

/**
 * OpenAI provider.
 *
 * Streaming chat completions do not include a usage block unless
 * `stream_options.include_usage` is set, so it is set here — otherwise every
 * OpenAI turn would be recorded as "usage not reported".
 */

const MODELS: ModelDescriptor[] = [
  {
    id: 'gpt-4o',
    providerId: 'openai',
    displayName: 'GPT-4o',
    description: 'Strong general-purpose model with vision support.',
    tier: 'ADVANCED',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsVision: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsReasoning: false,
    inputCostPerMTok: 2.5,
    outputCostPerMTok: 10,
    sortOrder: 40,
  },
  {
    id: 'gpt-4o-mini',
    providerId: 'openai',
    displayName: 'GPT-4o mini',
    description: 'Low-latency, low-cost model for everyday questions.',
    tier: 'FAST',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsVision: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsReasoning: false,
    inputCostPerMTok: 0.15,
    outputCostPerMTok: 0.6,
    sortOrder: 50,
  },
];

export const OPENAI_EMBEDDING_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
};

function toOpenAIMessages(
  messages: ChatMessage[],
  system: string | undefined,
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const result: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (system) result.push({ role: 'system', content: system });

  for (const message of messages) {
    if (message.role === 'system') {
      result.push({ role: 'system', content: message.content.map(textOf).join('\n') });
      continue;
    }
    if (message.role === 'assistant') {
      result.push({ role: 'assistant', content: message.content.map(textOf).join('') });
      continue;
    }
    result.push({
      role: 'user',
      content: message.content.map((part) =>
        part.type === 'image'
          ? ({
              type: 'image_url',
              image_url: { url: `data:${part.mimeType};base64,${part.data}` },
            } satisfies OpenAI.Chat.Completions.ChatCompletionContentPartImage)
          : ({ type: 'text', text: part.text } satisfies OpenAI.Chat.Completions.ChatCompletionContentPartText),
      ),
    });
  }
  return result;
}

function textOf(part: ChatMessage['content'][number]): string {
  return part.type === 'text' ? part.text : '[image]';
}

function mapFinishReason(reason: string | null | undefined): FinishReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'content_filter':
      return 'content_filter';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    default:
      return 'stop';
  }
}

function translateError(error: unknown): AppError {
  if (error instanceof OpenAI.AuthenticationError) {
    return new AppError('PROVIDER_UNAVAILABLE', 'The OpenAI provider is not configured correctly.', {
      cause: error,
    });
  }
  if (error instanceof OpenAI.PermissionDeniedError) {
    return new AppError('MODEL_UNAVAILABLE', 'This account does not have access to that model.', {
      cause: error,
    });
  }
  if (error instanceof OpenAI.RateLimitError) {
    return new AppError('PROVIDER_RATE_LIMITED', 'OpenAI is rate limiting requests. Try again shortly.', {
      cause: error,
      retryable: true,
    });
  }
  if (error instanceof OpenAI.BadRequestError) {
    const message = String(error.message ?? '');
    if (/context length|maximum context|too many tokens/i.test(message)) {
      return new AppError('CONTEXT_TOO_LARGE', 'This conversation is too long for the selected model.', {
        cause: error,
      });
    }
    return new AppError('PROVIDER_ERROR', 'OpenAI rejected the request.', { cause: error });
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new AppError('PROVIDER_TIMEOUT', 'OpenAI took too long to respond.', {
      cause: error,
      retryable: true,
    });
  }
  if (error instanceof OpenAI.APIError) {
    const status = error.status ?? 502;
    return new AppError('PROVIDER_ERROR', status >= 500 ? 'OpenAI is temporarily unavailable.' : 'OpenAI could not complete the request.', {
      cause: error,
      retryable: status >= 500,
    });
  }
  return new AppError('PROVIDER_ERROR', 'The AI provider failed unexpectedly.', { cause: error });
}

export class OpenAIProvider implements AIProvider, EmbeddingProvider {
  readonly id = 'openai';
  readonly displayName = 'OpenAI';

  #client: OpenAI | null = null;

  isConfigured(): boolean {
    return Boolean(env.OPENAI_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  #getClient(): OpenAI {
    if (!this.isConfigured()) {
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        'OpenAI models are unavailable because no OpenAI API key is configured.',
      );
    }
    this.#client ??= new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 2 });
    return this.#client;
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const client = this.#getClient();
    const usage: TokenUsage = { ...UNREPORTED_USAGE };
    let finishReason: FinishReason = 'stop';

    try {
      const stream = await client.chat.completions.create(
        {
          model: request.model.id,
          messages: toOpenAIMessages(request.messages, request.system),
          max_tokens: Math.min(request.maxOutputTokens ?? 16_000, request.model.maxOutputTokens),
          temperature: request.temperature,
          stream: true,
          // Without this the final chunk carries no usage at all.
          stream_options: { include_usage: true },
        },
        { signal: request.signal },
      );

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (choice?.delta?.content) {
          yield { type: 'text', text: choice.delta.content };
        }
        if (choice?.finish_reason) {
          finishReason = mapFinishReason(choice.finish_reason);
        }
        if (chunk.usage) {
          usage.inputTokens = chunk.usage.prompt_tokens ?? null;
          usage.outputTokens = chunk.usage.completion_tokens ?? null;
          usage.cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? null;
          usage.reported = true;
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
    try {
      const response = await client.chat.completions.create(
        {
          model: request.model.id,
          messages: toOpenAIMessages(request.messages, request.system),
          max_tokens: Math.min(request.maxOutputTokens ?? 4_000, request.model.maxOutputTokens),
          temperature: request.temperature,
        },
        { signal: request.signal },
      );

      return {
        text: response.choices[0]?.message?.content ?? '',
        finishReason: mapFinishReason(response.choices[0]?.finish_reason),
        usage: {
          inputTokens: response.usage?.prompt_tokens ?? null,
          outputTokens: response.usage?.completion_tokens ?? null,
          cachedTokens: response.usage?.prompt_tokens_details?.cached_tokens ?? null,
          reported: Boolean(response.usage),
        },
      };
    } catch (error) {
      throw translateError(error);
    }
  }

  async embed(texts: string[], model: string): Promise<EmbeddingResult> {
    const client = this.#getClient();
    try {
      const response = await client.embeddings.create({ model, input: texts });
      const vectors = response.data
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding);

      return {
        vectors,
        model: response.model,
        dimensions: vectors[0]?.length ?? OPENAI_EMBEDDING_DIMENSIONS[model] ?? 0,
        usage: {
          inputTokens: response.usage?.prompt_tokens ?? null,
          outputTokens: null,
          cachedTokens: null,
          reported: Boolean(response.usage),
        },
      };
    } catch (error) {
      throw translateError(error);
    }
  }
}
