import type { Request, Response } from 'express';
import { z } from 'zod';
import { sendData, sendNoContent } from '../../lib/http.js';
import { currentUser } from '../../middleware/auth.js';
import { AppError } from '../../lib/errors.js';
import { env } from '../../config/env.js';
import * as service from './file.service.js';
import { ALLOWED_FILE_TYPES } from './file-types.js';

export const uploadBody = z.object({
  conversationId: z.string().uuid().optional(),
});

export async function upload(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];

  if (files.length === 0) {
    throw AppError.badRequest('No file was included in the upload.');
  }

  const { conversationId } = uploadBody.parse(req.body ?? {});

  const results = [];
  for (const file of files) {
    results.push(
      await service.uploadAttachment({
        userId: user.id,
        conversationId,
        filename: file.originalname,
        declaredMimeType: file.mimetype,
        buffer: file.buffer,
      }),
    );
  }

  sendData(res, results, 201);
}

export async function list(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const conversationId =
    typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
  sendData(res, await service.listAttachments(user.id, conversationId));
}

export async function download(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const { attachment, stream } = await service.readAttachment(user.id, req.params.id);

  res.setHeader('Content-Type', attachment.mimeType);
  res.setHeader('Content-Length', String(attachment.sizeBytes));
  // `attachment` (never `inline`) plus a locked-down CSP: a stored SVG or HTML
  // file must not be able to execute in the app's origin.
  res.setHeader('Content-Disposition', `attachment; filename="${attachment.filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");

  stream.pipe(res);
}

export async function remove(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  await service.deleteAttachment(user.id, req.params.id);
  sendNoContent(res);
}

/** Lets the composer show accurate limits instead of hard-coding them. */
export function capabilities(_req: Request, res: Response): void {
  sendData(res, {
    maxBytes: env.MAX_UPLOAD_BYTES,
    maxPerMessage: env.MAX_ATTACHMENTS_PER_MESSAGE,
    types: ALLOWED_FILE_TYPES.map((spec) => ({
      mimeType: spec.mimeType,
      extensions: spec.extensions,
      label: spec.label,
      kind: spec.kind,
    })),
  });
}
