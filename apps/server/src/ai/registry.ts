import { AppError } from '../lib/errors.js';
import { AnthropicProvider } from './providers/anthropic.provider.js';
import { DevProvider } from './providers/dev.provider.js';
import { OpenAIProvider } from './providers/openai.provider.js';
import {
  supportsEmbeddings,
  type AIProvider,
  type EmbeddingProvider,
  type ModelDescriptor,
} from './types/index.js';

/**
 * The provider registry.
 *
 * Adding a vendor is: implement `AIProvider`, then add one line here. Nothing
 * downstream — routes, controllers, the chat service — needs to change.
 */
export class ProviderRegistry {
  readonly #providers = new Map<string, AIProvider>();

  constructor(providers: AIProvider[]) {
    for (const provider of providers) this.#providers.set(provider.id, provider);
  }

  all(): AIProvider[] {
    return [...this.#providers.values()];
  }

  /** Providers that actually hold credentials right now. */
  available(): AIProvider[] {
    return this.all().filter((provider) => provider.isConfigured());
  }

  has(id: string): boolean {
    return this.#providers.has(id);
  }

  get(id: string): AIProvider {
    const provider = this.#providers.get(id);
    if (!provider) {
      throw new AppError('PROVIDER_UNAVAILABLE', 'That AI provider is not available.');
    }
    return provider;
  }

  /** Every model known to the code, regardless of credentials. */
  allModels(): ModelDescriptor[] {
    return this.all().flatMap((provider) => provider.listModels());
  }

  /** Models whose provider is configured and can serve a request today. */
  availableModels(): ModelDescriptor[] {
    return this.available().flatMap((provider) => provider.listModels());
  }

  embeddingProvider(id: string): (AIProvider & EmbeddingProvider) | null {
    const provider = this.#providers.get(id);
    if (!provider || !provider.isConfigured() || !supportsEmbeddings(provider)) return null;
    return provider;
  }
}

export const providerRegistry = new ProviderRegistry([
  new AnthropicProvider(),
  new OpenAIProvider(),
  new DevProvider(),
]);
