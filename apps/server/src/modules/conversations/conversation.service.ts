import type { Conversation, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import {
  messageInclude,
  serializeMessage,
  type MessageDTO,
  type MessageWithRelations,
} from '../messages/message.serializer.js';

/**
 * Conversation rules.
 *
 * Every function takes the caller's `userId` and scopes its query by it. There
 * is deliberately no "fetch by id" that omits the owner — that is the shape of
 * bug that leaks other people's chats, so it does not exist in this module.
 */

export interface ConversationSummary {
  id: string;
  title: string;
  titleIsCustom: boolean;
  status: Conversation['status'];
  pinned: boolean;
  modelId: string | null;
  projectId: string | null;
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetail extends ConversationSummary {
  systemPrompt: string | null;
}

export function serializeConversation(conversation: Conversation): ConversationDetail {
  return {
    id: conversation.id,
    title: conversation.title,
    titleIsCustom: conversation.titleIsCustom,
    status: conversation.status,
    pinned: conversation.pinned,
    modelId: conversation.modelId,
    projectId: conversation.projectId,
    messageCount: conversation.messageCount,
    lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    systemPrompt: conversation.systemPrompt,
  };
}

/**
 * The single ownership gate.
 *
 * Returns 404 rather than 403 for a conversation owned by someone else: a 403
 * would confirm the id exists, which is itself a small information leak.
 */
export async function requireConversation(
  userId: string,
  conversationId: string,
): Promise<Conversation> {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId, deletedAt: null },
  });
  if (!conversation) {
    throw AppError.notFound('That conversation could not be found.');
  }
  return conversation;
}

export type ConversationFilter = 'all' | 'pinned' | 'archived';

export interface ListOptions {
  userId: string;
  filter?: ConversationFilter;
  projectId?: string | null;
  cursor?: string;
  limit: number;
}

export async function listConversations(options: ListOptions) {
  const { userId, filter = 'all', limit } = options;

  const where: Prisma.ConversationWhereInput = {
    userId,
    deletedAt: null,
    ...(filter === 'archived' ? { status: 'ARCHIVED' } : { status: 'ACTIVE' }),
    ...(filter === 'pinned' ? { pinned: true } : {}),
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
  };

  const rows = await prisma.conversation.findMany({
    where,
    // Pinned first, then most recently active. `updatedAt` is the tiebreaker so
    // a brand-new empty conversation still appears at the top.
    orderBy: [{ pinned: 'desc' }, { lastMessageAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
    take: limit + 1,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  return {
    items: items.map(serializeConversation),
    pageInfo: { hasMore, nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null },
  };
}

export interface CreateConversationInput {
  title?: string;
  modelId?: string;
  projectId?: string | null;
  systemPrompt?: string | null;
}

export async function createConversation(
  userId: string,
  input: CreateConversationInput,
): Promise<ConversationDetail> {
  if (input.projectId) await requireProject(userId, input.projectId);

  const conversation = await prisma.conversation.create({
    data: {
      userId,
      title: input.title?.trim() || 'New chat',
      titleIsCustom: Boolean(input.title?.trim()),
      modelId: input.modelId ?? null,
      projectId: input.projectId ?? null,
      systemPrompt: input.systemPrompt ?? null,
    },
  });

  return serializeConversation(conversation);
}

export interface UpdateConversationInput {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  modelId?: string | null;
  systemPrompt?: string | null;
  projectId?: string | null;
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  input: UpdateConversationInput,
): Promise<ConversationDetail> {
  await requireConversation(userId, conversationId);
  if (input.projectId) await requireProject(userId, input.projectId);

  const data: Prisma.ConversationUpdateInput = {};
  if (input.title !== undefined) {
    data.title = input.title.trim() || 'New chat';
    data.titleIsCustom = true;
  }
  if (input.pinned !== undefined) data.pinned = input.pinned;
  if (input.archived !== undefined) data.status = input.archived ? 'ARCHIVED' : 'ACTIVE';
  if (input.systemPrompt !== undefined) data.systemPrompt = input.systemPrompt;
  if (input.modelId !== undefined) {
    data.model = input.modelId ? { connect: { id: input.modelId } } : { disconnect: true };
  }
  if (input.projectId !== undefined) {
    data.project = input.projectId ? { connect: { id: input.projectId } } : { disconnect: true };
  }

  const updated = await prisma.conversation.update({ where: { id: conversationId }, data });
  return serializeConversation(updated);
}

/**
 * Soft delete.
 *
 * The row is retained (and excluded from every query in this module) so a
 * mis-click is recoverable and so usage records keep a valid reference. A purge
 * job can hard-delete after a retention window.
 */
export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await requireConversation(userId, conversationId);
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { deletedAt: new Date(), pinned: false },
  });
  logger.info({ userId, conversationId }, 'conversation deleted');
}

/** Removes every message but keeps the conversation, its title and settings. */
export async function clearConversation(userId: string, conversationId: string): Promise<void> {
  await requireConversation(userId, conversationId);
  await prisma.$transaction([
    prisma.message.deleteMany({ where: { conversationId } }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { messageCount: 0, lastMessageAt: null },
    }),
  ]);
}

/**
 * Duplicate a conversation with its full message history.
 *
 * Done in one transaction: a half-copied conversation would be worse than none.
 */
export async function duplicateConversation(
  userId: string,
  conversationId: string,
): Promise<ConversationDetail> {
  const source = await requireConversation(userId, conversationId);

  const messages = await prisma.message.findMany({
    where: { conversationId, status: { in: ['COMPLETE', 'ERROR'] } },
    include: { parts: true },
    orderBy: { sequence: 'asc' },
  });

  const copy = await prisma.$transaction(async (tx) => {
    const created = await tx.conversation.create({
      data: {
        userId,
        title: `${source.title} (copy)`,
        titleIsCustom: true,
        modelId: source.modelId,
        projectId: source.projectId,
        systemPrompt: source.systemPrompt,
        messageCount: messages.length,
        lastMessageAt: messages.at(-1)?.createdAt ?? null,
      },
    });

    for (const message of messages) {
      await tx.message.create({
        data: {
          conversationId: created.id,
          role: message.role,
          status: message.status,
          sequence: message.sequence,
          modelId: message.modelId,
          finishReason: message.finishReason,
          inputTokens: message.inputTokens,
          outputTokens: message.outputTokens,
          parts: {
            create: message.parts.map((part) => ({
              type: part.type,
              position: part.position,
              text: part.text,
              metadata: part.metadata ?? undefined,
              // Attachments are intentionally not re-linked: the copy should
              // not share mutable file rows with the original.
            })),
          },
        },
      });
    }

    return created;
  });

  return serializeConversation(copy);
}

export interface ListMessagesOptions {
  userId: string;
  conversationId: string;
  limit: number;
  before?: number;
}

/**
 * Messages are paged from the newest backwards (that is what a chat window
 * needs) and returned in ascending order ready to render.
 */
export async function listMessages(options: ListMessagesOptions): Promise<{
  items: MessageDTO[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}> {
  await requireConversation(options.userId, options.conversationId);

  const rows = await prisma.message.findMany({
    where: {
      conversationId: options.conversationId,
      ...(options.before !== undefined ? { sequence: { lt: options.before } } : {}),
    },
    include: messageInclude,
    orderBy: { sequence: 'desc' },
    take: options.limit + 1,
  });

  const hasMore = rows.length > options.limit;
  const page = hasMore ? rows.slice(0, options.limit) : rows;
  const ascending = [...page].reverse() as MessageWithRelations[];

  return {
    items: ascending.map(serializeMessage),
    pageInfo: {
      hasMore,
      nextCursor: hasMore ? String(ascending[0]?.sequence ?? '') : null,
    },
  };
}

async function requireProject(userId: string, projectId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId } });
  if (!project) throw AppError.notFound('That project could not be found.');
  return project;
}

export { requireProject };
