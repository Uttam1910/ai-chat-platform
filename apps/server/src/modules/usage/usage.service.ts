import { Prisma, type UsageStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import type { ModelDescriptor, TokenUsage } from '../../ai/types/index.js';

/**
 * Usage accounting.
 *
 * The rule this module exists to enforce: a token count is written only when a
 * provider actually reported one. `tokensReported = false` records "we don't
 * know", which is a different fact from zero and the only honest answer when a
 * stream is cut short before any usage block arrives. Anything built on top —
 * plans, quotas, invoices — can then trust the numbers.
 */

export interface RecordUsageInput {
  userId: string;
  conversationId?: string | null;
  messageId?: string | null;
  model: ModelDescriptor;
  usage: TokenUsage;
  durationMs: number;
  status: UsageStatus;
  operation?: string;
}

function estimateCost(model: ModelDescriptor, usage: TokenUsage): Prisma.Decimal | null {
  if (!usage.reported) return null;
  if (model.inputCostPerMTok === null || model.outputCostPerMTok === null) return null;

  const input = ((usage.inputTokens ?? 0) / 1_000_000) * model.inputCostPerMTok;
  const output = ((usage.outputTokens ?? 0) / 1_000_000) * model.outputCostPerMTok;
  return new Prisma.Decimal((input + output).toFixed(6));
}

export async function recordUsage(input: RecordUsageInput): Promise<void> {
  const { usage } = input;
  const totalTokens = usage.reported
    ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
    : null;

  try {
    await prisma.usageRecord.create({
      data: {
        userId: input.userId,
        conversationId: input.conversationId ?? null,
        messageId: input.messageId ?? null,
        providerId: input.model.providerId,
        modelId: input.model.id,
        operation: input.operation ?? 'chat.completion',
        status: input.status,
        inputTokens: usage.reported ? usage.inputTokens : null,
        outputTokens: usage.reported ? usage.outputTokens : null,
        cachedTokens: usage.reported ? usage.cachedTokens : null,
        totalTokens,
        tokensReported: usage.reported,
        estimatedCost: estimateCost(input.model, usage),
        durationMs: input.durationMs,
      },
    });
  } catch (error) {
    // Accounting must never take down a completed answer.
    logger.error({ err: error, userId: input.userId }, 'failed to record usage');
  }
}

export interface UsageSummary {
  windowDays: number;
  totals: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    /** Requests whose provider returned no usage block. */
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

export async function getUsageSummary(userId: string, windowDays = 30): Promise<UsageSummary> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const [aggregate, unreported, grouped, models, daily] = await Promise.all([
    prisma.usageRecord.aggregate({
      where: { userId, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, totalTokens: true, estimatedCost: true },
    }),
    prisma.usageRecord.count({
      where: { userId, createdAt: { gte: since }, tokensReported: false },
    }),
    prisma.usageRecord.groupBy({
      by: ['modelId', 'providerId'],
      where: { userId, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, estimatedCost: true },
    }),
    prisma.aiModel.findMany({ select: { id: true, displayName: true } }),
    prisma.$queryRaw<{ date: Date; requests: bigint; total_tokens: bigint | null }[]>`
      SELECT date_trunc('day', created_at) AS date,
             count(*) AS requests,
             coalesce(sum(total_tokens), 0) AS total_tokens
      FROM usage_records
      WHERE user_id = ${userId}::uuid AND created_at >= ${since}
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  ]);

  const nameById = new Map(models.map((model) => [model.id, model.displayName]));

  return {
    windowDays,
    totals: {
      requests: aggregate._count._all,
      inputTokens: aggregate._sum.inputTokens ?? 0,
      outputTokens: aggregate._sum.outputTokens ?? 0,
      totalTokens: aggregate._sum.totalTokens ?? 0,
      estimatedCostUsd: Number(aggregate._sum.estimatedCost ?? 0),
      unreportedRequests: unreported,
    },
    byModel: grouped
      .map((row) => ({
        modelId: row.modelId,
        displayName: nameById.get(row.modelId) ?? row.modelId,
        providerId: row.providerId,
        requests: row._count._all,
        inputTokens: row._sum.inputTokens ?? 0,
        outputTokens: row._sum.outputTokens ?? 0,
        estimatedCostUsd: Number(row._sum.estimatedCost ?? 0),
      }))
      .sort((a, b) => b.requests - a.requests),
    daily: daily.map((row) => ({
      date: row.date.toISOString().slice(0, 10),
      requests: Number(row.requests),
      totalTokens: Number(row.total_tokens ?? 0),
    })),
  };
}
