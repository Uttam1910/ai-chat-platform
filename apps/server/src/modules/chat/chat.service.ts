import type { Conversation, Message, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError, isAppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { streamChat } from '../../ai/services/ai.service.js';
import { getDefaultModel, resolveModel } from '../../ai/services/model-catalog.service.js';
import type { ChatMessage, ModelDescriptor, TokenUsage } from '../../ai/types/index.js';
import { UNREPORTED_USAGE } from '../../ai/types/index.js';
import {
  messageInclude,
  serializeMessage,
  type MessageDTO,
  type MessageWithRelations,
} from '../messages/message.serializer.js';
import { attachToMessage } from '../files/file.service.js';
import { recordUsage } from '../usage/usage.service.js';
import {
  requireConversation,
  serializeConversation,
} from '../conversations/conversation.service.js';
import { buildChatContext } from './context.service.js';
import type { MessageQuota } from './quota.js';
import { createRun, finishRun, getRunByMessage, publish, type Run } from './run-registry.js';
import { deriveTitleFromText, generateConversationTitle } from './title.service.js';

/**
 * Chat orchestration.
 *
 * The controller's job is to open an SSE stream and forward run events. All
 * decisions — which model, what history, what gets persisted, what happens when
 * the provider fails — live here, so the same logic serves the streaming
 * endpoint, regeneration, editing and continuation without duplication.
 */

type Tx = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/** Deltas are batched before touching Postgres; a write per token would be absurd. */
const FLUSH_INTERVAL_MS = 700;
const FLUSH_CHARS = 400;

/** Ceiling on auto-titling, which sits between the last token and `done`. */
const TITLE_TIMEOUT_MS = 8_000;

/** Resolves to `null` rather than rejecting when the deadline passes. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface StartRunResult {
  run: Run;
  conversation: ReturnType<typeof serializeConversation>;
  userMessage: MessageDTO | null;
  assistantMessage: MessageDTO;
}

/**
 * Allocates the next message sequence.
 *
 * Takes a row lock on the conversation first so two sends racing on the same
 * conversation cannot both read the same maximum and collide on the
 * `(conversation_id, sequence)` unique constraint.
 */
async function nextSequence(tx: Tx, conversationId: string): Promise<number> {
  await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
  const rows = await tx.$queryRaw<{ max: number | null }[]>`
    SELECT MAX(sequence) AS max FROM messages WHERE conversation_id = ${conversationId}::uuid
  `;
  return (rows[0]?.max ?? 0) + 1;
}

async function resolveRequestedModel(
  modelId: string | null | undefined,
  conversation: Conversation | null,
): Promise<ModelDescriptor> {
  // Order of trust: explicit request → the conversation's last model → default.
  // Every branch goes through `resolveModel`, which re-validates server-side.
  if (modelId) return resolveModel(modelId);
  if (conversation?.modelId) {
    try {
      return await resolveModel(conversation.modelId);
    } catch {
      // The conversation's model was disabled since it was last used.
    }
  }
  return getDefaultModel();
}

export interface SendMessageInput {
  userId: string;
  conversationId?: string;
  text: string;
  modelId?: string;
  attachmentIds?: string[];
  /**
   * An allowance to spend on this request. Omitted for callers with no cap.
   * Consumed only once the request is known to be well-formed and servable, so
   * a validation failure never costs anything.
   */
  quota?: MessageQuota;
  /** Resolves the model, overriding any client-supplied id. */
  resolveModelOverride?: () => Promise<ModelDescriptor>;
}

/**
 * Persists a user turn plus an empty assistant turn, then starts generation.
 *
 * Both rows are written before a single token is requested. That ordering is
 * what makes the stream recoverable: if the process dies mid-answer, the
 * conversation still contains the question and a message marked as failed,
 * rather than silently losing the turn.
 */
export async function sendMessage(input: SendMessageInput): Promise<StartRunResult> {
  const existing = input.conversationId
    ? await requireConversation(input.userId, input.conversationId)
    : null;

  const model = input.resolveModelOverride
    ? await input.resolveModelOverride()
    : await resolveRequestedModel(input.modelId, existing);
  const text = input.text.trim();
  const attachmentIds = input.attachmentIds ?? [];

  if (!text && attachmentIds.length === 0) {
    throw AppError.badRequest('Enter a message or attach a file.');
  }

  // Everything that can refuse the request has now run: ownership, model
  // resolution, validation. Only here does the request cost something.
  await input.quota?.consume();

  let persisted;
  try {
    persisted = await prisma.$transaction(async (tx) => {
      const target =
        existing ??
        (await tx.conversation.create({
          data: {
            userId: input.userId,
            title: text ? deriveTitleFromText(text) : 'New chat',
            modelId: model.id,
          },
        }));

      const sequence = await nextSequence(tx, target.id);

      const user = await tx.message.create({
        data: {
          conversationId: target.id,
          role: 'USER',
          status: 'COMPLETE',
          sequence,
          parts: text ? { create: [{ type: 'TEXT', position: 0, text }] } : undefined,
        },
        include: messageInclude,
      });

      const assistant = await tx.message.create({
        data: {
          conversationId: target.id,
          role: 'ASSISTANT',
          status: 'PENDING',
          sequence: sequence + 1,
          parentId: user.id,
          modelId: model.id,
        },
        include: messageInclude,
      });

      const updated = await tx.conversation.update({
        where: { id: target.id },
        data: {
          modelId: model.id,
          lastMessageAt: new Date(),
          messageCount: { increment: 2 },
        },
      });

      return {
        conversation: updated,
        userMessage: user as MessageWithRelations,
        assistantMessage: assistant as MessageWithRelations,
      };
    });
  } catch (error) {
    // The allowance was spent on a turn that was never written. Hand it back.
    await input.quota?.refund('persistence_failed');
    throw error;
  }

  const { conversation, userMessage, assistantMessage } = persisted;

  // Attachment binding re-verifies ownership of every file id.
  if (attachmentIds.length > 0) {
    await attachToMessage(input.userId, attachmentIds, userMessage.id, conversation.id);
  }

  const hydratedUser = (await prisma.message.findUniqueOrThrow({
    where: { id: userMessage.id },
    include: messageInclude,
  })) as MessageWithRelations;

  const run = beginRun({
    userId: input.userId,
    conversation,
    model,
    assistantMessageId: assistantMessage.id,
    upToSequence: userMessage.sequence,
    retrievalQuery: text,
    isFirstExchange: conversation.messageCount <= 2,
    firstUserMessage: text,
    quota: input.quota,
  });

  return {
    run,
    conversation: serializeConversation(conversation),
    userMessage: serializeMessage(hydratedUser),
    assistantMessage: serializeMessage(assistantMessage as MessageWithRelations),
  };
}

/**
 * Re-runs an assistant turn in place.
 *
 * The existing row is reused — same id, same position in the thread — so the UI
 * replaces the answer rather than growing a duplicate turn.
 */
export async function regenerate(input: {
  userId: string;
  messageId: string;
  modelId?: string;
  quota?: MessageQuota;
  resolveModelOverride?: () => Promise<ModelDescriptor>;
}): Promise<StartRunResult> {
  const target = await requireAssistantMessage(input.userId, input.messageId);
  const conversation = await requireConversation(input.userId, target.conversationId);

  if (getRunByMessage(target.id)?.finished === false) {
    throw AppError.conflict('That message is still being generated.');
  }

  const model = input.resolveModelOverride
    ? await input.resolveModelOverride()
    : await resolveRequestedModel(input.modelId, conversation);

  // Regenerating is a fresh call to the provider, so it costs the same as a new
  // message. Metering it is also what stops an unlimited-free-answers loop.
  await input.quota?.consume();

  let reset;
  try {
    reset = await prisma.$transaction(async (tx) => {
      await tx.messagePart.deleteMany({ where: { messageId: target.id } });
      return tx.message.update({
        where: { id: target.id },
        data: {
          status: 'PENDING',
          modelId: model.id,
          finishReason: null,
          errorCode: null,
          errorMessage: null,
          latencyMs: null,
          inputTokens: null,
          outputTokens: null,
        },
        include: messageInclude,
      });
    });
  } catch (error) {
    await input.quota?.refund('persistence_failed');
    throw error;
  }

  const previousUser = await prisma.message.findFirst({
    where: { conversationId: conversation.id, sequence: { lt: target.sequence }, role: 'USER' },
    include: messageInclude,
    orderBy: { sequence: 'desc' },
  });

  const run = beginRun({
    userId: input.userId,
    conversation,
    model,
    assistantMessageId: target.id,
    upToSequence: target.sequence - 1,
    retrievalQuery: previousUser ? textOf(previousUser as MessageWithRelations) : '',
    isFirstExchange: false,
    quota: input.quota,
  });

  return {
    run,
    conversation: serializeConversation(conversation),
    userMessage: null,
    assistantMessage: serializeMessage(reset as MessageWithRelations),
  };
}

/**
 * Continues an answer that stopped at the output limit.
 *
 * The nudge is passed to the provider as a transient turn and is never
 * persisted — it is a mechanism, not part of the conversation.
 */
export async function continueGeneration(input: {
  userId: string;
  messageId: string;
  quota?: MessageQuota;
  resolveModelOverride?: () => Promise<ModelDescriptor>;
}): Promise<StartRunResult> {
  const target = await requireAssistantMessage(input.userId, input.messageId);
  const conversation = await requireConversation(input.userId, target.conversationId);
  const model = input.resolveModelOverride
    ? await input.resolveModelOverride()
    : await resolveRequestedModel(target.modelId, conversation);

  await input.quota?.consume();

  let outcome;
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const sequence = await nextSequence(tx, conversation.id);
      const created = await tx.message.create({
        data: {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          status: 'PENDING',
          sequence,
          parentId: target.id,
          modelId: model.id,
        },
        include: messageInclude,
      });
      const updated = await tx.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: new Date(), messageCount: { increment: 1 } },
      });
      return { assistant: created, updatedConversation: updated };
    });
  } catch (error) {
    await input.quota?.refund('persistence_failed');
    throw error;
  }

  const { assistant, updatedConversation } = outcome;

  const run = beginRun({
    userId: input.userId,
    conversation: updatedConversation,
    model,
    assistantMessageId: assistant.id,
    upToSequence: target.sequence,
    retrievalQuery: '',
    isFirstExchange: false,
    quota: input.quota,
    transientInstruction:
      'Continue your previous response from exactly where it stopped. Do not repeat any text you have already written, and do not restate the question.',
  });

  return {
    run,
    conversation: serializeConversation(updatedConversation),
    userMessage: null,
    assistantMessage: serializeMessage(assistant as MessageWithRelations),
  };
}

/**
 * Edits a user turn and re-answers from that point.
 *
 * Everything after the edited message is removed: keeping replies to a question
 * that was never asked would leave the thread incoherent.
 */
export async function editAndResend(input: {
  userId: string;
  messageId: string;
  text: string;
  modelId?: string;
  quota?: MessageQuota;
  resolveModelOverride?: () => Promise<ModelDescriptor>;
}): Promise<StartRunResult> {
  const message = await prisma.message.findFirst({
    where: {
      id: input.messageId,
      role: 'USER',
      conversation: { userId: input.userId, deletedAt: null },
    },
    include: messageInclude,
  });
  if (!message) throw AppError.notFound('That message could not be found.');

  const conversation = await requireConversation(input.userId, message.conversationId);
  const model = input.resolveModelOverride
    ? await input.resolveModelOverride()
    : await resolveRequestedModel(input.modelId, conversation);
  const text = input.text.trim();
  if (!text) throw AppError.badRequest('A message cannot be empty.');

  await input.quota?.consume();

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      await tx.message.deleteMany({
        where: { conversationId: conversation.id, sequence: { gt: message.sequence } },
      });

      await tx.messagePart.deleteMany({ where: { messageId: message.id, type: 'TEXT' } });
      const updatedMessage = await tx.message.update({
        where: { id: message.id },
        data: {
          editedAt: new Date(),
          parts: { create: [{ type: 'TEXT', position: 0, text }] },
        },
        include: messageInclude,
      });

      const created = await tx.message.create({
        data: {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          status: 'PENDING',
          sequence: message.sequence + 1,
          parentId: message.id,
          modelId: model.id,
        },
        include: messageInclude,
      });

      const count = await tx.message.count({ where: { conversationId: conversation.id } });
      const updated = await tx.conversation.update({
        where: { id: conversation.id },
        data: { messageCount: count, lastMessageAt: new Date(), modelId: model.id },
      });

      return { edited: updatedMessage, assistant: created, updatedConversation: updated };
    });
  } catch (error) {
    await input.quota?.refund('persistence_failed');
    throw error;
  }

  const { edited, assistant, updatedConversation } = result;

  const run = beginRun({
    userId: input.userId,
    conversation: updatedConversation,
    model,
    assistantMessageId: assistant.id,
    upToSequence: message.sequence,
    retrievalQuery: text,
    isFirstExchange: false,
    quota: input.quota,
  });

  return {
    run,
    conversation: serializeConversation(updatedConversation),
    userMessage: serializeMessage(edited as MessageWithRelations),
    assistantMessage: serializeMessage(assistant as MessageWithRelations),
  };
}

// ---------------------------------------------------------------------------
// Run execution
// ---------------------------------------------------------------------------

interface BeginRunInput {
  userId: string;
  conversation: Conversation;
  model: ModelDescriptor;
  assistantMessageId: string;
  upToSequence: number;
  retrievalQuery: string;
  isFirstExchange: boolean;
  firstUserMessage?: string;
  transientInstruction?: string;
  quota?: MessageQuota;
}

/**
 * Starts generation and returns immediately.
 *
 * Generation is intentionally *not* tied to the HTTP request: the caller
 * subscribes to the run, and if that subscriber goes away the run carries on to
 * completion and persists. Only an explicit cancel stops it.
 */
function beginRun(input: BeginRunInput): Run {
  const run = createRun({
    userId: input.userId,
    conversationId: input.conversation.id,
    messageId: input.assistantMessageId,
  });

  void executeRun(run, input).catch((error) => {
    logger.error({ err: error, runId: run.id }, 'run crashed');
    finishRun(run, {
      type: 'error',
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong while generating a response.',
      retryable: true,
      hasPartialText: run.text.length > 0,
    });
  });

  return run;
}

async function executeRun(run: Run, input: BeginRunInput): Promise<void> {
  const startedAt = Date.now();
  const maxOutputTokens = Math.min(16_000, input.model.maxOutputTokens);
  let usage: TokenUsage = { ...UNREPORTED_USAGE };
  let finishReason = 'stop';

  const writer = createPartWriter(run.messageId);

  try {
    const context = await buildChatContext({
      conversation: input.conversation,
      model: input.model,
      userId: input.userId,
      upToSequence: input.upToSequence,
      retrievalQuery: input.retrievalQuery,
      maxOutputTokens,
    });

    if (context.messages.length === 0) {
      throw AppError.badRequest('There is nothing to respond to in this conversation.');
    }

    const messages: ChatMessage[] = input.transientInstruction
      ? [
          ...context.messages,
          { role: 'user', content: [{ type: 'text', text: input.transientInstruction }] },
        ]
      : context.messages;

    await prisma.message.update({
      where: { id: run.messageId },
      data: { status: 'STREAMING' },
    });

    for await (const event of streamChat({
      model: input.model,
      system: context.system,
      messages,
      maxOutputTokens,
      signal: run.abort.signal,
    })) {
      switch (event.type) {
        case 'text':
          publish(run, { type: 'text', text: event.text });
          await writer.appendText(run.text);
          break;
        case 'reasoning':
          publish(run, { type: 'reasoning', text: event.text });
          await writer.appendReasoning(run.reasoning);
          break;
        case 'usage':
          usage = event.usage;
          publish(run, {
            type: 'usage',
            inputTokens: event.usage.inputTokens,
            outputTokens: event.usage.outputTokens,
            reported: event.usage.reported,
          });
          break;
        case 'finish':
          finishReason = event.finishReason;
          break;
      }
    }

    await writer.flush(run.text, run.reasoning);

    const cancelled = run.cancelledByUser || finishReason === 'cancelled';
    const latencyMs = Date.now() - startedAt;

    await prisma.message.update({
      where: { id: run.messageId },
      data: {
        status: cancelled ? 'CANCELLED' : 'COMPLETE',
        finishReason: cancelled ? 'cancelled' : finishReason,
        latencyMs,
        inputTokens: usage.reported ? usage.inputTokens : null,
        outputTokens: usage.reported ? usage.outputTokens : null,
      },
    });

    await recordUsage({
      userId: input.userId,
      conversationId: input.conversation.id,
      messageId: run.messageId,
      model: input.model,
      usage,
      durationMs: latencyMs,
      status: cancelled ? 'CANCELLED' : 'SUCCESS',
    });

    // The title is emitted before `done`, because `done` closes the stream and
    // any event after it would never reach the client. By this point the answer
    // has already streamed in full, so the only thing waiting is the sidebar
    // label — and the call is bounded so a slow title cannot hold the run open.
    if (!cancelled && input.isFirstExchange && run.text) {
      const title = await withTimeout(
        generateConversationTitle({
          userId: input.userId,
          conversationId: input.conversation.id,
          model: input.model,
          firstUserMessage: input.firstUserMessage ?? '',
          firstReply: run.text,
        }),
        TITLE_TIMEOUT_MS,
      );
      if (title) publish(run, { type: 'title', title });
    }

    finishRun(run, {
      type: 'done',
      status: cancelled ? 'CANCELLED' : 'COMPLETE',
      finishReason: cancelled ? 'cancelled' : finishReason,
      latencyMs,
    });
  } catch (error) {
    await handleRunFailure(run, input, error, startedAt, usage, writer);
  }
}

async function handleRunFailure(
  run: Run,
  input: BeginRunInput,
  error: unknown,
  startedAt: number,
  usage: TokenUsage,
  writer: PartWriter,
): Promise<void> {
  const appError = isAppError(error)
    ? error
    : AppError.internal('The model could not complete this response.', { cause: error });

  const latencyMs = Date.now() - startedAt;
  const hasPartialText = run.text.length > 0;

  // Nothing was produced, so nothing should have been charged. This covers the
  // cases a visitor cannot be blamed for: the provider was unreachable, refused
  // the request, or died before the first token. A run that emitted *some* text
  // is not refunded — the provider billed us and the reader got something they
  // can use.
  if (!hasPartialText && input.quota) {
    await input.quota.refund(`no_output:${appError.code}`);
  }

  // Partial output is kept. A half answer the user can read and continue from
  // is more useful than an empty bubble, and discarding it silently loses work.
  try {
    await writer.flush(run.text, run.reasoning);
    await prisma.message.update({
      where: { id: run.messageId },
      data: {
        status: 'ERROR',
        errorCode: appError.code,
        errorMessage: appError.message,
        finishReason: 'error',
        latencyMs,
      },
    });
  } catch (persistError) {
    logger.error({ err: persistError, runId: run.id }, 'failed to persist run failure');
  }

  await recordUsage({
    userId: input.userId,
    conversationId: input.conversation.id,
    messageId: run.messageId,
    model: input.model,
    usage,
    durationMs: latencyMs,
    status: 'ERROR',
  });

  logger.warn(
    {
      runId: run.id,
      userId: input.userId,
      provider: input.model.providerId,
      model: input.model.id,
      errorCategory: appError.code,
      err: appError.cause ?? appError,
    },
    'generation failed',
  );

  finishRun(run, {
    type: 'error',
    code: appError.code,
    message: appError.message,
    retryable: appError.retryable,
    hasPartialText,
  });
}

// ---------------------------------------------------------------------------
// Incremental persistence
// ---------------------------------------------------------------------------

interface PartWriter {
  appendText(fullText: string): Promise<void>;
  appendReasoning(fullReasoning: string): Promise<void>;
  flush(fullText: string, fullReasoning: string): Promise<void>;
}

/**
 * Writes streaming content to the database at a sane cadence.
 *
 * Text is written as the *whole* accumulated value rather than as appended
 * fragments, so a dropped write is corrected by the next one instead of leaving
 * a hole. Reasoning occupies position 0 and the answer position 1, matching the
 * order they are displayed in.
 */
function createPartWriter(messageId: string): PartWriter {
  let lastFlushAt = 0;
  let lastTextLength = 0;
  let pending: Promise<void> = Promise.resolve();

  const upsert = async (
    position: number,
    type: 'TEXT' | 'REASONING',
    text: string,
  ): Promise<void> => {
    await prisma.messagePart.upsert({
      where: { messageId_position: { messageId, position } },
      create: { messageId, position, type, text },
      update: { text },
    });
  };

  const maybeFlush = async (text: string): Promise<void> => {
    const now = Date.now();
    if (now - lastFlushAt < FLUSH_INTERVAL_MS && text.length - lastTextLength < FLUSH_CHARS) {
      return;
    }
    lastFlushAt = now;
    lastTextLength = text.length;
    await upsert(1, 'TEXT', text);
  };

  return {
    async appendText(fullText) {
      // Serialised so two flushes cannot interleave on the same row.
      pending = pending
        .then(() => maybeFlush(fullText))
        .catch((error) => {
          logger.warn({ err: error, messageId }, 'streaming flush failed');
        });
      await pending;
    },
    async appendReasoning(fullReasoning) {
      pending = pending
        .then(async () => {
          const now = Date.now();
          if (now - lastFlushAt < FLUSH_INTERVAL_MS) return;
          await upsert(0, 'REASONING', fullReasoning);
        })
        .catch((error) => logger.warn({ err: error, messageId }, 'reasoning flush failed'));
      await pending;
    },
    async flush(fullText, fullReasoning) {
      await pending.catch(() => undefined);
      if (fullReasoning) await upsert(0, 'REASONING', fullReasoning);
      if (fullText) await upsert(1, 'TEXT', fullText);
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function requireAssistantMessage(userId: string, messageId: string): Promise<Message> {
  const message = await prisma.message.findFirst({
    where: {
      id: messageId,
      role: 'ASSISTANT',
      conversation: { userId, deletedAt: null },
    },
  });
  if (!message) throw AppError.notFound('That message could not be found.');
  return message;
}

function textOf(message: MessageWithRelations): string {
  return message.parts
    .filter((part) => part.type === 'TEXT' && part.text)
    .map((part) => part.text)
    .join('');
}

/** Ownership check used by the cancel and attach endpoints. */
export async function requireRunOwnership(userId: string, run: Run): Promise<void> {
  if (run.userId !== userId) {
    // Same reasoning as conversations: do not confirm the id exists.
    throw AppError.notFound('That response could not be found.');
  }
}

export const chatInternals = { nextSequence, createPartWriter };
export type { Prisma };
