import { z } from 'zod';

const MAX_MESSAGE_CHARS = 100_000;

export const sendMessageBody = z.object({
  conversationId: z.string().uuid().optional(),
  message: z.string().max(MAX_MESSAGE_CHARS, 'That message is too long to send.').default(''),
  modelId: z.string().max(120).optional(),
  attachmentIds: z.array(z.string().uuid()).max(20).optional(),
});

export const regenerateBody = z.object({
  messageId: z.string().uuid(),
  modelId: z.string().max(120).optional(),
});

export const continueBody = z.object({
  messageId: z.string().uuid(),
});

export const editBody = z.object({
  messageId: z.string().uuid(),
  message: z.string().trim().min(1, 'A message cannot be empty.').max(MAX_MESSAGE_CHARS),
  modelId: z.string().max(120).optional(),
});

export const runParam = z.object({ runId: z.string().uuid() });
