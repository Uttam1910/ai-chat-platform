import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import {
  type AIProvider,
  type ChatRequest,
  type GenerateResult,
  type ModelDescriptor,
  type StreamEvent,
} from '../types/index.js';

/**
 * Local development / test provider.
 *
 * This exists so the full pipeline — streaming, cancellation, persistence,
 * usage accounting, retries — can be exercised in CI and by a developer who has
 * not yet added a vendor key. It is refused outright when NODE_ENV=production
 * and is surfaced in the UI as "Local echo" so it can never be mistaken for a
 * real model.
 *
 * Its usage numbers are its own real accounting (whitespace-delimited tokens),
 * not an estimate of what a hosted model would have charged.
 */

const MODEL: ModelDescriptor = {
  id: 'local-echo',
  providerId: 'dev',
  displayName: 'Local echo (development)',
  description: 'Offline stand-in that streams a deterministic reply. Not a real model.',
  tier: 'FAST',
  contextWindow: 32_000,
  maxOutputTokens: 4_096,
  supportsVision: false,
  supportsStreaming: true,
  supportsTools: false,
  supportsReasoning: false,
  inputCostPerMTok: 0,
  outputCostPerMTok: 0,
  sortOrder: 900,
};

/**
 * Pacing knob for the local provider.
 *
 * Streaming, cancellation and re-attachment are all about what happens *while*
 * a run is open, so the tests that cover them need a run that stays open long
 * enough to act on. Real providers give that for free; this one is instant, so
 * the delay is exposed here rather than being faked with sleeps in the tests.
 *
 * Zero in tests by default (fast suite); the streaming tests raise it.
 */
export const devProviderPacing = {
  chunkDelayMs: env.isTest ? 0 : 12,
};

function countTokens(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function buildReply(request: ChatRequest): string {
  const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
  const prompt =
    lastUser?.content
      .map((part) => (part.type === 'text' ? part.text : `[image: ${part.mimeType}]`))
      .join('\n')
      .trim() ?? '';

  const turns = request.messages.length;

  return [
    `You said: **${prompt.slice(0, 500) || '(empty message)'}**`,
    '',
    'This reply comes from the local echo provider, which runs entirely on your machine.',
    'Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to `.env` and restart the server to talk to a real model.',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Model requested | \`${request.model.id}\` |`,
    `| Messages in context | ${turns} |`,
    `| System prompt | ${request.system ? 'present' : 'none'} |`,
    '',
    '```ts',
    'const provider = registry.get(model.providerId);',
    'for await (const event of provider.stream(request)) {',
    '  if (event.type === "text") emit(event.text);',
    '}',
    '```',
  ].join('\n');
}

export class DevProvider implements AIProvider {
  readonly id = 'dev';
  readonly displayName = 'Local (development)';

  isConfigured(): boolean {
    return env.ENABLE_DEV_PROVIDER && !env.isProduction;
  }

  listModels(): ModelDescriptor[] {
    return [MODEL];
  }

  #assertAvailable(): void {
    if (!this.isConfigured()) {
      throw new AppError('PROVIDER_UNAVAILABLE', 'The local echo provider is disabled.');
    }
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.#assertAvailable();
    const reply = buildReply(request);
    // Chunk on word boundaries so the client sees realistic incremental text.
    const chunks = reply.match(/\S+\s*/g) ?? [reply];

    let emitted = '';
    for (const chunk of chunks) {
      if (request.signal?.aborted) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: countTokens(JSON.stringify(request.messages)),
            outputTokens: countTokens(emitted),
            cachedTokens: null,
            reported: true,
          },
        };
        yield { type: 'finish', finishReason: 'cancelled' };
        return;
      }
      emitted += chunk;
      yield { type: 'text', text: chunk };
      if (devProviderPacing.chunkDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, devProviderPacing.chunkDelayMs));
      }
    }

    yield {
      type: 'usage',
      usage: {
        inputTokens: countTokens(JSON.stringify(request.messages)),
        outputTokens: countTokens(reply),
        cachedTokens: null,
        reported: true,
      },
    };
    yield { type: 'finish', finishReason: 'stop' };
  }

  async generate(request: ChatRequest): Promise<GenerateResult> {
    this.#assertAvailable();

    // `generate` is used for short internal jobs — today, conversation titling.
    // A real model reads the instruction and answers it; this provider cannot,
    // so it extracts the quoted user turn from the prompt and summarises that.
    // Without this it would echo the instruction itself back as the title.
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const prompt =
      lastUser?.content.find((part) => part.type === 'text')?.text ?? 'New conversation';

    const quoted = /^User:\s*(.+?)(?:\n\nAssistant:|$)/ms.exec(prompt);
    const source = (quoted?.[1] ?? prompt).trim();

    const title = source
      .replace(/[`*_#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .slice(0, 6)
      .join(' ')
      .replace(/[.,;:!?]+$/, '');

    return {
      text: title || 'New conversation',
      finishReason: 'stop',
      usage: {
        inputTokens: countTokens(source),
        outputTokens: countTokens(title),
        cachedTokens: null,
        reported: true,
      },
    };
  }
}
