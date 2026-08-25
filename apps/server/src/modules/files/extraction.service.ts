import { fileTypeFromBuffer } from 'file-type';
import mammoth from 'mammoth';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { findSpecByMime, type FileTypeSpec } from './file-types.js';

/**
 * Content sniffing and text extraction.
 *
 * Two separate jobs, both security-relevant:
 *   1. Decide what a file *actually* is, from its bytes, not its name or the
 *      Content-Type the browser claimed.
 *   2. Turn it into plain text for retrieval.
 */

/** Text formats have no magic bytes, so they are validated by decoding instead. */
const TEXT_MIME_TYPES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

export interface DetectedType {
  mimeType: string;
  spec: FileTypeSpec;
}

function looksLikeText(buffer: Buffer): boolean {
  // A UTF-8 decode that round-trips, with no NUL bytes and few control chars.
  const sample = buffer.subarray(0, 8192);
  if (sample.includes(0)) return false;
  const text = sample.toString('utf8');
  if (text.includes('�')) return false;
  // eslint-disable-next-line no-control-regex
  const control = text.match(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g);
  return (control?.length ?? 0) / Math.max(text.length, 1) < 0.01;
}

/**
 * Resolves the real type of an upload.
 *
 * The client's declared type is used only to pick which text format to record
 * when the bytes are plain text; anything binary must match a sniffed
 * signature on the allow-list.
 */
export async function detectFileType(
  buffer: Buffer,
  declaredMimeType: string,
  filename: string,
): Promise<DetectedType> {
  // `fileTypeFromBuffer` throws End-Of-Stream on a truncated file whose magic
  // bytes start a chunk it cannot finish reading. A truncated upload is a
  // client problem, not a server fault, so a throw is treated as "no signature"
  // and the content falls through to the text check below — which rejects it.
  let sniffed: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
  try {
    sniffed = await fileTypeFromBuffer(buffer);
  } catch {
    sniffed = undefined;
  }

  if (sniffed) {
    const spec = findSpecByMime(sniffed.mime);
    if (!spec) {
      throw new AppError(
        'UNSUPPORTED_MEDIA_TYPE',
        `${filename} is a ${sniffed.mime} file, which is not supported.`,
      );
    }
    return { mimeType: sniffed.mime, spec };
  }

  // No binary signature: the only remaining acceptable answer is text.
  const declared = declaredMimeType.split(';')[0].trim().toLowerCase();
  const candidate = TEXT_MIME_TYPES.has(declared) ? declared : 'text/plain';

  if (!looksLikeText(buffer)) {
    throw new AppError(
      'UNSUPPORTED_MEDIA_TYPE',
      `${filename} is not a supported file type.`,
    );
  }

  if (candidate === 'application/json') {
    try {
      JSON.parse(buffer.toString('utf8'));
    } catch {
      // Malformed JSON is still perfectly good text.
      const spec = findSpecByMime('text/plain');
      return { mimeType: 'text/plain', spec: spec! };
    }
  }

  const spec = findSpecByMime(candidate);
  if (!spec) throw new AppError('UNSUPPORTED_MEDIA_TYPE', `${filename} is not supported.`);
  return { mimeType: candidate, spec };
}

export interface ExtractionResult {
  text: string;
  pageCount: number | null;
}

/**
 * Extracts plain text.
 *
 * Failures are reported, never swallowed: the attachment is marked FAILED with
 * a reason so the UI can say "this PDF is image-only" instead of silently
 * attaching an empty document.
 */
export async function extractText(
  buffer: Buffer,
  mimeType: string,
): Promise<ExtractionResult> {
  switch (mimeType) {
    case 'application/pdf': {
      // Imported lazily: pdf-parse pulls in a large PDF.js bundle.
      const { default: pdfParse } = await import('pdf-parse');
      const parsed = await pdfParse(buffer);
      return { text: parsed.text.trim(), pageCount: parsed.numpages ?? null };
    }

    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
      const result = await mammoth.extractRawText({ buffer });
      for (const message of result.messages) {
        logger.debug({ message }, 'docx extraction notice');
      }
      return { text: result.value.trim(), pageCount: null };
    }

    case 'text/plain':
    case 'text/markdown':
    case 'text/csv':
    case 'application/json':
      return { text: buffer.toString('utf8').trim(), pageCount: null };

    default:
      return { text: '', pageCount: null };
  }
}

/**
 * Splits text into overlapping chunks for retrieval.
 *
 * Splitting happens on paragraph boundaries where possible so a chunk is a
 * coherent passage; the overlap keeps a sentence that straddles a boundary
 * retrievable from either side.
 */
export interface Chunk {
  content: string;
  tokenEstimate: number;
}

const TARGET_CHARS = 3200;
const OVERLAP_CHARS = 320;

export function chunkText(text: string): Chunk[] {
  const normalised = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!normalised) return [];
  if (normalised.length <= TARGET_CHARS) {
    return [{ content: normalised, tokenEstimate: estimateTokens(normalised) }];
  }

  const paragraphs = normalised.split(/\n\n+/);
  const chunks: Chunk[] = [];
  let current = '';

  const push = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push({ content: trimmed, tokenEstimate: estimateTokens(trimmed) });
  };

  for (const paragraph of paragraphs) {
    // A single oversized paragraph is hard-split rather than emitted whole.
    if (paragraph.length > TARGET_CHARS) {
      push();
      current = '';
      for (let offset = 0; offset < paragraph.length; offset += TARGET_CHARS - OVERLAP_CHARS) {
        const slice = paragraph.slice(offset, offset + TARGET_CHARS).trim();
        if (slice) chunks.push({ content: slice, tokenEstimate: estimateTokens(slice) });
      }
      continue;
    }

    if (current.length + paragraph.length + 2 > TARGET_CHARS) {
      push();
      current = current.slice(-OVERLAP_CHARS);
    }
    current += (current ? '\n\n' : '') + paragraph;
  }
  push();

  return chunks;
}

/**
 * Character-based token estimate (~4 chars/token for English prose).
 *
 * Deliberately labelled an estimate: it is used for budgeting context, never
 * for reporting usage. Billed numbers only ever come from a provider.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
