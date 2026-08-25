import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { generate } from '../../ai/services/ai.service.js';
import { providerRegistry } from '../../ai/registry.js';
import { TITLE_SYSTEM_PROMPT, buildTitleUserPrompt } from '../../ai/prompts/index.js';
import type { ModelDescriptor } from '../../ai/types/index.js';
import { recordUsage } from '../usage/usage.service.js';

/**
 * Automatic conversation titles.
 *
 * Runs once, after the first exchange, and only while the title is still the
 * placeholder. A title the user typed is never overwritten.
 *
 * Titling deliberately prefers the cheapest model the same provider offers: it
 * is a throwaway six-word label, and there is no reason to spend a frontier
 * model on it.
 */

const FALLBACK_TITLE_LENGTH = 60;

/** A short, sensible title without calling a model at all. */
export function deriveTitleFromText(text: string): string {
  const firstLine = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!firstLine) return 'New chat';
  if (firstLine.length <= FALLBACK_TITLE_LENGTH) return firstLine;
  const cut = firstLine.slice(0, FALLBACK_TITLE_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function pickTitleModel(preferred: ModelDescriptor): ModelDescriptor {
  const sameProvider = providerRegistry
    .get(preferred.providerId)
    .listModels()
    .filter((model) => model.tier === 'FAST');
  return sameProvider[0] ?? preferred;
}

function cleanTitle(raw: string): string {
  return raw
    .split('\n')[0]
    .replace(/^["'`\s]+|["'`\s.!?]+$/g, '')
    .replace(/^(title|conversation)\s*:\s*/i, '')
    .slice(0, 80)
    .trim();
}

export async function generateConversationTitle(input: {
  userId: string;
  conversationId: string;
  model: ModelDescriptor;
  firstUserMessage: string;
  firstReply: string;
}): Promise<string | null> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: input.conversationId },
    select: { titleIsCustom: true, title: true },
  });
  if (!conversation || conversation.titleIsCustom) return null;

  // A usable title even if the model call fails.
  let title = deriveTitleFromText(input.firstUserMessage);

  try {
    const titleModel = pickTitleModel(input.model);
    const startedAt = Date.now();

    const result = await generate({
      model: titleModel,
      system: TITLE_SYSTEM_PROMPT,
      maxOutputTokens: 64,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: buildTitleUserPrompt(input.firstUserMessage, input.firstReply) },
          ],
        },
      ],
    });

    const generated = cleanTitle(result.text);
    if (generated.length >= 2) title = generated;

    await recordUsage({
      userId: input.userId,
      conversationId: input.conversationId,
      model: titleModel,
      usage: result.usage,
      durationMs: Date.now() - startedAt,
      status: 'SUCCESS',
      operation: 'chat.title',
    });
  } catch (error) {
    // A missing title is cosmetic — never fail the conversation over it.
    logger.debug({ err: error, conversationId: input.conversationId }, 'title generation failed');
  }

  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { title, titleIsCustom: false },
  });

  return title;
}
