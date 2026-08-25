import type { Attachment, Message, MessagePart } from '@prisma/client';

/**
 * Wire shapes for messages.
 *
 * Serialisation lives apart from the services so every endpoint that returns a
 * message — list, create, stream replay, export — emits an identical object and
 * the client has one type to model.
 */

export interface AttachmentDTO {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: Attachment['kind'];
  status: Attachment['status'];
  pageCount: number | null;
  hasText: boolean;
  error: string | null;
  createdAt: string;
}

export interface MessagePartDTO {
  id: string;
  type: MessagePart['type'];
  position: number;
  text: string | null;
  metadata: unknown;
  attachment: AttachmentDTO | null;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: Message['role'];
  status: Message['status'];
  sequence: number;
  modelId: string | null;
  finishReason: string | null;
  error: { code: string; message: string } | null;
  latencyMs: number | null;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
  parts: MessagePartDTO[];
  attachments: AttachmentDTO[];
}

export type MessageWithRelations = Message & {
  parts: (MessagePart & { attachment: Attachment | null })[];
  attachments: Attachment[];
};

export function serializeAttachment(attachment: Attachment): AttachmentDTO {
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    kind: attachment.kind,
    status: attachment.status,
    pageCount: attachment.pageCount,
    hasText: Boolean(attachment.extractedText),
    error: attachment.error,
    createdAt: attachment.createdAt.toISOString(),
  };
}

export function serializeMessage(message: MessageWithRelations): MessageDTO {
  return {
    id: message.id,
    conversationId: message.conversationId,
    parentId: message.parentId,
    role: message.role,
    status: message.status,
    sequence: message.sequence,
    modelId: message.modelId,
    finishReason: message.finishReason,
    error:
      message.errorCode && message.errorMessage
        ? { code: message.errorCode, message: message.errorMessage }
        : null,
    latencyMs: message.latencyMs,
    usage:
      message.inputTokens !== null || message.outputTokens !== null
        ? { inputTokens: message.inputTokens, outputTokens: message.outputTokens }
        : null,
    editedAt: message.editedAt?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
    updatedAt: message.updatedAt.toISOString(),
    parts: [...message.parts]
      .sort((a, b) => a.position - b.position)
      .map((part) => ({
        id: part.id,
        type: part.type,
        position: part.position,
        text: part.text,
        metadata: part.metadata ?? null,
        attachment: part.attachment ? serializeAttachment(part.attachment) : null,
      })),
    attachments: message.attachments.map(serializeAttachment),
  };
}

/** The Prisma `include` that satisfies `MessageWithRelations`. */
export const messageInclude = {
  parts: { include: { attachment: true }, orderBy: { position: 'asc' } },
  attachments: true,
} as const;

/** Flattens a message's text parts — used for titles, exports and prompts. */
export function messageText(message: MessageWithRelations): string {
  return message.parts
    .filter((part) => part.type === 'TEXT' && part.text)
    .sort((a, b) => a.position - b.position)
    .map((part) => part.text)
    .join('');
}
