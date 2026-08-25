import { createRouter } from '../../lib/router.js';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { uploadRateLimit } from '../../middleware/rate-limit.js';
import { env } from '../../config/env.js';
import { ACCEPTED_MIME_TYPES } from './file-types.js';
import * as controller from './file.controller.js';

/**
 * Uploads are buffered in memory: the size cap is small, and the bytes are
 * needed in full for signature sniffing and text extraction before anything is
 * written to disk. Nothing untrusted reaches the filesystem until it has passed
 * validation.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_UPLOAD_BYTES,
    files: env.MAX_ATTACHMENTS_PER_MESSAGE,
    fields: 4,
  },
  fileFilter(_req, file, callback) {
    // A cheap first pass. `detectFileType` re-checks the actual bytes later.
    const declared = file.mimetype.split(';')[0].trim().toLowerCase();
    if (ACCEPTED_MIME_TYPES.includes(declared) || declared.startsWith('text/')) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
});

export const fileRouter = createRouter();

fileRouter.use(requireAuth);

fileRouter.get('/capabilities', controller.capabilities);
fileRouter.get('/', controller.list);
fileRouter.post('/', uploadRateLimit, upload.array('files', env.MAX_ATTACHMENTS_PER_MESSAGE), controller.upload);
fileRouter.get(
  '/:id/content',
  validate({ params: z.object({ id: z.string().uuid() }) }),
  controller.download,
);
fileRouter.delete(
  '/:id',
  validate({ params: z.object({ id: z.string().uuid() }) }),
  controller.remove,
);
