import type { AttachmentKind } from '@prisma/client';

/**
 * Upload allow-list.
 *
 * An allow-list rather than a block-list, and the declared MIME type is treated
 * as a hint only — `detectMimeType` sniffs the actual bytes before anything is
 * accepted, so renaming `payload.html` to `notes.txt` does not get it through.
 */

export interface FileTypeSpec {
  mimeType: string;
  extensions: string[];
  kind: AttachmentKind;
  /** Whether text can be pulled out for retrieval. */
  extractable: boolean;
  label: string;
}

export const ALLOWED_FILE_TYPES: FileTypeSpec[] = [
  { mimeType: 'application/pdf', extensions: ['.pdf'], kind: 'DOCUMENT', extractable: true, label: 'PDF' },
  {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensions: ['.docx'],
    kind: 'DOCUMENT',
    extractable: true,
    label: 'Word document',
  },
  { mimeType: 'text/plain', extensions: ['.txt', '.log'], kind: 'TEXT', extractable: true, label: 'Text' },
  { mimeType: 'text/markdown', extensions: ['.md', '.markdown'], kind: 'TEXT', extractable: true, label: 'Markdown' },
  { mimeType: 'text/csv', extensions: ['.csv'], kind: 'DATA', extractable: true, label: 'CSV' },
  { mimeType: 'application/json', extensions: ['.json'], kind: 'DATA', extractable: true, label: 'JSON' },
  { mimeType: 'image/png', extensions: ['.png'], kind: 'IMAGE', extractable: false, label: 'PNG image' },
  { mimeType: 'image/jpeg', extensions: ['.jpg', '.jpeg'], kind: 'IMAGE', extractable: false, label: 'JPEG image' },
  { mimeType: 'image/webp', extensions: ['.webp'], kind: 'IMAGE', extractable: false, label: 'WebP image' },
  { mimeType: 'image/gif', extensions: ['.gif'], kind: 'IMAGE', extractable: false, label: 'GIF image' },
];

const BY_MIME = new Map(ALLOWED_FILE_TYPES.map((spec) => [spec.mimeType, spec]));

export function findSpecByMime(mimeType: string): FileTypeSpec | undefined {
  return BY_MIME.get(mimeType.split(';')[0].trim().toLowerCase());
}

export const ACCEPTED_MIME_TYPES = ALLOWED_FILE_TYPES.map((spec) => spec.mimeType);
export const ACCEPTED_EXTENSIONS = ALLOWED_FILE_TYPES.flatMap((spec) => spec.extensions);

/** Image types that can be handed to a vision-capable model. */
export const VISION_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
