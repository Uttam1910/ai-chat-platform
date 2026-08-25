import type { Attachment } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { sha256Hex } from '../../lib/crypto.js';
import { env } from '../../config/env.js';
import { storage } from '../../storage/storage.js';
import { serializeAttachment, type AttachmentDTO } from '../messages/message.serializer.js';
import { chunkText, detectFileType, estimateTokens, extractText } from './extraction.service.js';
import { embedAttachmentChunks } from './retrieval.service.js';
import { requireConversation } from '../conversations/conversation.service.js';

/**
 * Attachment lifecycle: validate → store → extract → chunk → embed.
 *
 * The first four steps are awaited so the upload response already reports
 * whether the file is usable. Embedding is a network round-trip to a third
 * party, so it runs in the background and retrieval falls back to full-text
 * ranking until it lands.
 */

export interface UploadInput {
  userId: string;
  conversationId?: string | null;
  filename: string;
  declaredMimeType: string;
  buffer: Buffer;
}

export async function uploadAttachment(input: UploadInput): Promise<AttachmentDTO> {
  if (input.buffer.byteLength === 0) {
    throw AppError.badRequest(`${input.filename} is empty.`);
  }
  if (input.buffer.byteLength > env.MAX_UPLOAD_BYTES) {
    throw new AppError(
      'PAYLOAD_TOO_LARGE',
      `${input.filename} is larger than the ${Math.round(env.MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`,
    );
  }

  if (input.conversationId) {
    // Ownership of the target conversation, before anything is written.
    await requireConversation(input.userId, input.conversationId);
  }

  const detected = await detectFileType(input.buffer, input.declaredMimeType, input.filename);
  const { key } = await storage.put(input.userId, input.filename, input.buffer);

  const attachment = await prisma.attachment.create({
    data: {
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      // Only the display name is kept from the client, and it is trimmed to a
      // basename so a crafted path cannot appear in exports or headers.
      filename: sanitiseFilename(input.filename),
      mimeType: detected.mimeType,
      sizeBytes: input.buffer.byteLength,
      kind: detected.spec.kind,
      status: detected.spec.extractable ? 'PROCESSING' : 'READY',
      storageKey: key,
      checksum: sha256Hex(input.buffer),
    },
  });

  if (!detected.spec.extractable) return serializeAttachment(attachment);

  const processed = await processDocument(attachment, input.buffer);
  return serializeAttachment(processed);
}

function sanitiseFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\x00-\x1F\x7F"]/g, '').slice(0, 200) || 'file';
}

async function processDocument(attachment: Attachment, buffer: Buffer): Promise<Attachment> {
  try {
    const { text, pageCount } = await extractText(buffer, attachment.mimeType);

    if (!text) {
      return prisma.attachment.update({
        where: { id: attachment.id },
        data: {
          status: 'FAILED',
          error:
            attachment.mimeType === 'application/pdf'
              ? 'No selectable text found — this looks like a scanned PDF.'
              : 'No readable text could be extracted from this file.',
        },
      });
    }

    const chunks = chunkText(text);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.documentChunk.deleteMany({ where: { attachmentId: attachment.id } });
      if (chunks.length > 0) {
        await tx.documentChunk.createMany({
          data: chunks.map((chunk, index) => ({
            attachmentId: attachment.id,
            position: index,
            content: chunk.content,
            tokenEstimate: chunk.tokenEstimate,
          })),
        });
      }
      return tx.attachment.update({
        where: { id: attachment.id },
        data: {
          status: 'READY',
          extractedText: text.slice(0, 1_000_000),
          pageCount,
          tokenEstimate: estimateTokens(text),
          error: null,
        },
      });
    });

    // Background: never blocks the upload response.
    void embedAttachmentChunks(attachment.id).catch((error) =>
      logger.warn({ err: error, attachmentId: attachment.id }, 'embedding failed'),
    );

    return updated;
  } catch (error) {
    logger.warn({ err: error, attachmentId: attachment.id }, 'document processing failed');
    return prisma.attachment.update({
      where: { id: attachment.id },
      data: { status: 'FAILED', error: 'This file could not be read.' },
    });
  }
}

/** Ownership gate for every file operation. */
export async function requireAttachment(userId: string, attachmentId: string): Promise<Attachment> {
  const attachment = await prisma.attachment.findFirst({
    where: { id: attachmentId, userId },
  });
  if (!attachment) throw AppError.notFound('That file could not be found.');
  return attachment;
}

export async function listAttachments(userId: string, conversationId?: string) {
  const rows = await prisma.attachment.findMany({
    where: { userId, ...(conversationId ? { conversationId } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map(serializeAttachment);
}

export async function deleteAttachment(userId: string, attachmentId: string): Promise<void> {
  const attachment = await requireAttachment(userId, attachmentId);
  await prisma.attachment.delete({ where: { id: attachment.id } });
  // Storage cleanup after the row is gone: an orphaned blob is recoverable,
  // a row pointing at a missing blob is a broken UI.
  await storage.delete(attachment.storageKey).catch((error) => {
    logger.warn({ err: error, key: attachment.storageKey }, 'blob delete failed');
  });
}

export async function readAttachment(userId: string, attachmentId: string) {
  const attachment = await requireAttachment(userId, attachmentId);
  const stream = await storage.createReadStream(attachment.storageKey);
  return { attachment, stream };
}

/**
 * Binds uploaded files to the message that sends them, and to its conversation.
 * Called inside the send transaction so a file can never be attached to a
 * conversation the caller does not own.
 */
export async function attachToMessage(
  userId: string,
  attachmentIds: string[],
  messageId: string,
  conversationId: string,
): Promise<Attachment[]> {
  if (attachmentIds.length === 0) return [];
  if (attachmentIds.length > env.MAX_ATTACHMENTS_PER_MESSAGE) {
    throw AppError.badRequest(
      `You can attach at most ${env.MAX_ATTACHMENTS_PER_MESSAGE} files to one message.`,
    );
  }

  const owned = await prisma.attachment.findMany({
    where: { id: { in: attachmentIds }, userId },
  });
  if (owned.length !== attachmentIds.length) {
    throw AppError.notFound('One or more of those files could not be found.');
  }

  await prisma.attachment.updateMany({
    where: { id: { in: attachmentIds }, userId },
    data: { messageId, conversationId },
  });

  return prisma.attachment.findMany({ where: { id: { in: attachmentIds } } });
}
