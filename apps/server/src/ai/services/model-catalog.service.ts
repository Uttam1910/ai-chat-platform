import type { AiModel, Prisma, Provider } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import { providerRegistry } from '../registry.js';
import type { ModelDescriptor, ModelTier } from '../types/index.js';

/**
 * Bridges the in-code model catalogue and the database.
 *
 * Capabilities (context window, vision, cost) come from code, because they are
 * facts about the vendor. Operational fields (`enabled`, `sortOrder`,
 * `isDefault`) live in the database so an admin surface can change them at
 * runtime without a deploy. The sync below respects that split: it refreshes
 * capabilities and leaves operator decisions alone.
 */

export interface AvailableModel extends ModelDescriptor {
  providerDisplayName: string;
  available: boolean;
  /** Why a model cannot be used, when it cannot. */
  unavailableReason?: string;
}

export async function syncModelCatalog(): Promise<void> {
  const descriptors = providerRegistry.allModels();

  await prisma.$transaction(async (tx) => {
    for (const provider of providerRegistry.all()) {
      await tx.provider.upsert({
        where: { id: provider.id },
        create: { id: provider.id, displayName: provider.displayName },
        update: { displayName: provider.displayName },
      });
    }

    for (const model of descriptors) {
      const capabilities = {
        providerId: model.providerId,
        displayName: model.displayName,
        description: model.description,
        tier: model.tier as ModelTier,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
        supportsVision: model.supportsVision,
        supportsStreaming: model.supportsStreaming,
        supportsTools: model.supportsTools,
        supportsReasoning: model.supportsReasoning,
        inputCostPerMTok: model.inputCostPerMTok,
        outputCostPerMTok: model.outputCostPerMTok,
      } satisfies Partial<Prisma.AiModelUncheckedCreateInput>;

      await tx.aiModel.upsert({
        where: { id: model.id },
        // `enabled` / `sortOrder` / `isDefault` are set on first insert only.
        create: {
          id: model.id,
          ...capabilities,
          sortOrder: model.sortOrder,
          isDefault: model.isDefault ?? false,
          enabled: true,
        },
        update: capabilities,
      });
    }
  });

  logger.info({ models: descriptors.length }, 'model catalogue synchronised');
}

function toDescriptor(row: AiModel): ModelDescriptor {
  return {
    id: row.id,
    providerId: row.providerId,
    displayName: row.displayName,
    description: row.description,
    tier: row.tier,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    supportsVision: row.supportsVision,
    supportsStreaming: row.supportsStreaming,
    supportsTools: row.supportsTools,
    supportsReasoning: row.supportsReasoning,
    inputCostPerMTok: row.inputCostPerMTok ? Number(row.inputCostPerMTok) : null,
    outputCostPerMTok: row.outputCostPerMTok ? Number(row.outputCostPerMTok) : null,
    sortOrder: row.sortOrder,
    isDefault: row.isDefault,
  };
}

function availability(row: AiModel & { provider: Provider }): {
  available: boolean;
  unavailableReason?: string;
} {
  if (!row.enabled) return { available: false, unavailableReason: 'Disabled by an administrator.' };
  if (!row.provider.enabled) {
    return { available: false, unavailableReason: 'This provider is currently disabled.' };
  }
  if (!providerRegistry.has(row.providerId)) {
    return { available: false, unavailableReason: 'This provider is no longer supported.' };
  }
  if (!providerRegistry.get(row.providerId).isConfigured()) {
    return {
      available: false,
      // The local provider has no credentials to configure — it is switched
      // off, which is a different thing to say.
      unavailableReason:
        row.providerId === 'dev'
          ? 'The local development provider is disabled on this server.'
          : 'No API key is configured for this provider.',
    };
  }
  return { available: true };
}

/**
 * The catalogue the browser is shown. Unavailable models are still returned —
 * with a reason — so the UI can explain rather than silently hide them.
 */
export async function listModelsForUser(): Promise<AvailableModel[]> {
  const rows = await prisma.aiModel.findMany({
    include: { provider: true },
    orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }],
  });

  return rows.map((row) => ({
    ...toDescriptor(row),
    providerDisplayName: row.provider.displayName,
    ...availability(row),
  }));
}

/**
 * Server-side model resolution.
 *
 * This is the only place a model id from a browser is accepted, and it is
 * rejected unless the row exists, is enabled, and its provider holds
 * credentials. Nothing else in the codebase trusts a client-supplied model.
 */
export async function resolveModel(modelId: string): Promise<ModelDescriptor> {
  const row = await prisma.aiModel.findUnique({
    where: { id: modelId },
    include: { provider: true },
  });

  if (!row) {
    throw new AppError('MODEL_UNAVAILABLE', 'That model does not exist.');
  }

  const state = availability(row);
  if (!state.available) {
    // Deliberately a rejection, not a silent substitution: answering with a
    // different model than the one the caller asked for would misattribute the
    // response and the usage record.
    throw new AppError(
      'MODEL_UNAVAILABLE',
      `${row.displayName} is unavailable. ${state.unavailableReason ?? ''}`.trim(),
    );
  }

  return toDescriptor(row);
}

/** The model used when a request does not name one. */
export async function getDefaultModel(): Promise<ModelDescriptor> {
  const rows = await prisma.aiModel.findMany({
    include: { provider: true },
    orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
  });

  const usable = rows.find((row) => availability(row).available);
  if (!usable) {
    throw new AppError(
      'PROVIDER_UNAVAILABLE',
      'No AI model is available. Add a provider API key to the server configuration.',
    );
  }
  return toDescriptor(usable);
}
