import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { embed, isEmbeddingConfigured } from '../../ai/services/ai.service.js';
import type { RetrievedPassage } from '../../ai/prompts/index.js';

/**
 * Retrieval over a conversation's attached documents.
 *
 * Embeddings are stored as raw little-endian Float32 bytes rather than a
 * pgvector column, because pgvector is not guaranteed to be installed. The
 * candidate set is bounded by construction — only chunks from files attached to
 * *this* conversation — so exact cosine similarity in application code is both
 * accurate and fast at this scale. docs/rag.md documents the pgvector upgrade
 * for when a corpus outgrows it.
 *
 * When no embedding provider is configured, retrieval degrades to Postgres
 * full-text ranking instead of switching off.
 */

/**
 * Float32 little-endian, written through a DataView.
 *
 * Explicit endianness rather than a Float32Array view: the bytes are persisted
 * and could later be read on a big-endian host or by another language.
 */
export function encodeEmbedding(vector: number[]): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(vector.length * 4);
  const view = new DataView(buffer);
  for (let i = 0; i < vector.length; i += 1) view.setFloat32(i * 4, vector[i], true);
  return new Uint8Array(buffer);
}

export function decodeEmbedding(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dot / denominator;
}

export interface RetrieveOptions {
  conversationId: string;
  query: string;
  limit?: number;
  /** Restrict to specific attachments (e.g. the files on this very message). */
  attachmentIds?: string[];
}

export async function retrievePassages(options: RetrieveOptions): Promise<RetrievedPassage[]> {
  const limit = options.limit ?? 6;
  const query = options.query.trim();
  if (!query) return [];

  const attachmentWhere = {
    conversationId: options.conversationId,
    status: 'READY' as const,
    ...(options.attachmentIds?.length ? { id: { in: options.attachmentIds } } : {}),
  };

  const attachments = await prisma.attachment.findMany({
    where: attachmentWhere,
    select: { id: true, filename: true },
  });
  if (attachments.length === 0) return [];

  const attachmentIds = attachments.map((file) => file.id);
  const nameById = new Map(attachments.map((file) => [file.id, file.filename]));

  if (isEmbeddingConfigured()) {
    const vectorHits = await retrieveByEmbedding(attachmentIds, query, limit);
    if (vectorHits.length > 0) {
      return vectorHits.map((hit) => ({
        source: nameById.get(hit.attachmentId) ?? 'document',
        content: hit.content,
        score: hit.score,
      }));
    }
  }

  const textHits = await retrieveByFullText(attachmentIds, query, limit);
  return textHits.map((hit) => ({
    source: nameById.get(hit.attachment_id) ?? 'document',
    content: hit.content,
    score: hit.score,
  }));
}

async function retrieveByEmbedding(
  attachmentIds: string[],
  query: string,
  limit: number,
): Promise<{ attachmentId: string; content: string; score: number }[]> {
  const embedded = await embed([query]);
  const queryVector = embedded?.vectors[0];
  if (!queryVector) return [];

  const chunks = await prisma.documentChunk.findMany({
    where: { attachmentId: { in: attachmentIds }, embedding: { not: null } },
    select: { attachmentId: true, content: true, embedding: true },
  });
  if (chunks.length === 0) return [];

  const target = Float32Array.from(queryVector);

  return chunks
    .map((chunk) => ({
      attachmentId: chunk.attachmentId,
      content: chunk.content,
      score: cosineSimilarity(target, decodeEmbedding(chunk.embedding as Uint8Array)),
    }))
    // A weak match is worse than no match — it spends context and invites
    // the model to answer from an irrelevant passage.
    .filter((hit) => hit.score > 0.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

interface TextHit {
  attachment_id: string;
  content: string;
  score: number;
}

async function retrieveByFullText(
  attachmentIds: string[],
  query: string,
  limit: number,
): Promise<TextHit[]> {
  try {
    // `websearch_to_tsquery` tolerates arbitrary user text without throwing on
    // syntax, which `to_tsquery` does not.
    return await prisma.$queryRaw<TextHit[]>`
      SELECT attachment_id, content,
             ts_rank(search_vector, websearch_to_tsquery('english', ${query})) AS score
      FROM document_chunks
      WHERE attachment_id = ANY(${attachmentIds}::uuid[])
        AND search_vector @@ websearch_to_tsquery('english', ${query})
      ORDER BY score DESC
      LIMIT ${limit}
    `;
  } catch (error) {
    logger.warn({ err: error }, 'full-text retrieval failed');
    return [];
  }
}

/** Generates and stores embeddings for a freshly-chunked document. */
export async function embedAttachmentChunks(attachmentId: string): Promise<void> {
  if (!isEmbeddingConfigured()) return;

  const chunks = await prisma.documentChunk.findMany({
    where: { attachmentId, embedding: null },
    orderBy: { position: 'asc' },
    select: { id: true, content: true },
  });
  if (chunks.length === 0) return;

  const BATCH = 64;
  for (let offset = 0; offset < chunks.length; offset += BATCH) {
    const batch = chunks.slice(offset, offset + BATCH);
    const result = await embed(batch.map((chunk) => chunk.content));
    if (!result) return;

    await prisma.$transaction(
      batch.map((chunk, index) =>
        prisma.documentChunk.update({
          where: { id: chunk.id },
          data: {
            embedding: encodeEmbedding(result.vectors[index] ?? []),
            embeddingModel: result.model,
            embeddingDims: result.dimensions,
          },
        }),
      ),
    );
  }

  logger.debug({ attachmentId, chunks: chunks.length }, 'chunks embedded');
}
