import type { Attachment, Conversation } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { storage } from '../../storage/storage.js';
import { buildSystemPrompt, type RetrievedPassage } from '../../ai/prompts/index.js';
import type { ChatContent, ChatMessage, ModelDescriptor } from '../../ai/types/index.js';
import { estimateTokens } from '../files/extraction.service.js';
import { retrievePassages } from '../files/retrieval.service.js';
import { VISION_MIME_TYPES } from '../files/file-types.js';
import { messageInclude, type MessageWithRelations } from '../messages/message.serializer.js';

/**
 * Turns stored conversation state into a provider request.
 *
 * Two things make this more than a `map()`:
 *   - Context budgeting. Sending more than the model can hold is a hard 400
 *     from every provider, so history is trimmed here, oldest first, against a
 *     real budget derived from the model's window.
 *   - Attachment handling. Images go inline for vision models and are described
 *     in words for models that cannot see; document text arrives as retrieved
 *     passages rather than as whole files, which is what keeps a 200-page PDF
 *     from consuming the entire window.
 */

/** Headroom for tokeniser drift between our estimate and the provider's count. */
const SAFETY_MARGIN_TOKENS = 1_500;
const MAX_HISTORY_MESSAGES = 200;

export interface BuildContextInput {
  conversation: Conversation;
  model: ModelDescriptor;
  userId: string;
  /** Only messages at or below this sequence are included. */
  upToSequence: number;
  /** The prompt driving retrieval — usually the newest user message. */
  retrievalQuery: string;
  maxOutputTokens: number;
}

export interface ChatContext {
  system: string;
  messages: ChatMessage[];
  /** Reported to the client so a trimmed conversation is visible, not silent. */
  droppedMessages: number;
  retrievedPassages: RetrievedPassage[];
  estimatedInputTokens: number;
}

export async function buildChatContext(input: BuildContextInput): Promise<ChatContext> {
  const { conversation, model } = input;

  const [settings, project, history] = await Promise.all([
    prisma.userSettings.findUnique({ where: { userId: input.userId } }),
    conversation.projectId
      ? prisma.project.findUnique({ where: { id: conversation.projectId } })
      : Promise.resolve(null),
    prisma.message.findMany({
      where: {
        conversationId: conversation.id,
        sequence: { lte: input.upToSequence },
        role: { in: ['USER', 'ASSISTANT'] },
        status: { in: ['COMPLETE', 'CANCELLED'] },
      },
      include: messageInclude,
      orderBy: { sequence: 'asc' },
      take: MAX_HISTORY_MESSAGES,
    }),
  ]);

  const retrievedPassages = await retrieveIfAttachmentsPresent(
    conversation.id,
    input.retrievalQuery,
  );

  const system = buildSystemPrompt({
    projectPrompt: project?.systemPrompt,
    userPrompt: settings?.systemPrompt,
    conversationPrompt: conversation.systemPrompt,
    retrievedContext: retrievedPassages,
  });

  const converted: { message: ChatMessage; tokens: number }[] = [];
  for (const record of history as MessageWithRelations[]) {
    const message = await toChatMessage(record, model);
    if (message.content.length === 0) continue;
    converted.push({ message, tokens: countTokens(message) });
  }

  // Budget: what the window holds, minus the reply we are about to ask for,
  // minus the system prompt, minus headroom.
  const budget =
    model.contextWindow - input.maxOutputTokens - estimateTokens(system) - SAFETY_MARGIN_TOKENS;

  const kept: ChatMessage[] = [];
  let used = 0;
  let dropped = 0;

  // Newest first: the most recent turns are the ones worth keeping.
  for (let i = converted.length - 1; i >= 0; i -= 1) {
    const entry = converted[i];
    if (kept.length > 0 && used + entry.tokens > budget) {
      dropped = i + 1;
      break;
    }
    kept.unshift(entry.message);
    used += entry.tokens;
  }

  if (dropped > 0) {
    logger.debug(
      { conversationId: conversation.id, dropped, budget },
      'trimmed history to fit context window',
    );
  }

  return {
    system,
    messages: kept,
    droppedMessages: dropped,
    retrievedPassages,
    estimatedInputTokens: used + estimateTokens(system),
  };
}

async function retrieveIfAttachmentsPresent(
  conversationId: string,
  query: string,
): Promise<RetrievedPassage[]> {
  const ready = await prisma.attachment.count({
    where: { conversationId, status: 'READY', kind: { in: ['DOCUMENT', 'TEXT', 'DATA'] } },
  });
  if (ready === 0) return [];

  try {
    return await retrievePassages({ conversationId, query, limit: 6 });
  } catch (error) {
    logger.warn({ err: error, conversationId }, 'retrieval failed; continuing without context');
    return [];
  }
}

async function toChatMessage(
  record: MessageWithRelations,
  model: ModelDescriptor,
): Promise<ChatMessage> {
  const content: ChatContent[] = [];

  for (const attachment of record.attachments) {
    const part = await attachmentToContent(attachment, model);
    if (part) content.push(part);
  }

  const text = record.parts
    .filter((part) => part.type === 'TEXT' && part.text)
    .sort((a, b) => a.position - b.position)
    .map((part) => part.text)
    .join('');

  if (text.trim()) content.push({ type: 'text', text });

  return {
    role: record.role === 'ASSISTANT' ? 'assistant' : 'user',
    content,
  };
}

async function attachmentToContent(
  attachment: Attachment,
  model: ModelDescriptor,
): Promise<ChatContent | null> {
  if (attachment.kind === 'IMAGE' && VISION_MIME_TYPES.has(attachment.mimeType)) {
    if (!model.supportsVision) {
      return {
        type: 'text',
        text: `[The user attached an image, "${attachment.filename}". The selected model cannot view images — say so if the question depends on it.]`,
      };
    }
    try {
      const buffer = await storage.get(attachment.storageKey);
      return { type: 'image', mimeType: attachment.mimeType, data: buffer.toString('base64') };
    } catch (error) {
      logger.warn({ err: error, attachmentId: attachment.id }, 'could not read image attachment');
      return { type: 'text', text: `[Attached image "${attachment.filename}" could not be read.]` };
    }
  }

  if (attachment.status === 'FAILED') {
    return {
      type: 'text',
      text: `[The user attached "${attachment.filename}", but its text could not be extracted${attachment.error ? `: ${attachment.error}` : '.'}]`,
    };
  }

  // Document bodies are supplied through retrieval, not pasted wholesale.
  return {
    type: 'text',
    text: `[Attached file: "${attachment.filename}"${attachment.pageCount ? `, ${attachment.pageCount} pages` : ''}. Relevant excerpts appear in the system context.]`,
  };
}

function countTokens(message: ChatMessage): number {
  return message.content.reduce((total, part) => {
    if (part.type === 'text') return total + estimateTokens(part.text);
    // Vision cost varies by resolution; this is a deliberate over-estimate so
    // budgeting errs toward fitting rather than overflowing.
    return total + 1_400;
  }, 0);
}
