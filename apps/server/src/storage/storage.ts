import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

/**
 * Blob storage abstraction.
 *
 * Call sites only ever hold an opaque `key`. Swapping local disk for S3/GCS is
 * implementing this interface and changing the export at the bottom — no
 * service or controller changes.
 */
export interface StorageDriver {
  readonly id: string;
  put(userId: string, filename: string, data: Buffer): Promise<{ key: string; size: number }>;
  get(key: string): Promise<Buffer>;
  createReadStream(key: string): Promise<NodeJS.ReadableStream>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

/**
 * Keys are `<userId>/<uuid><ext>`. The original filename never touches the
 * filesystem, which removes path traversal and collision as a class of bug; the
 * display name lives in the database instead.
 */
function buildKey(userId: string, filename: string): string {
  const ext = path.extname(filename).toLowerCase().slice(0, 12).replace(/[^a-z0-9.]/g, '');
  return `${userId}/${randomUUID()}${ext}`;
}

export class LocalDiskStorage implements StorageDriver {
  readonly id = 'local';
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  /** Resolves a key inside the root and refuses anything that escapes it. */
  #resolve(key: string): string {
    const target = path.resolve(this.#root, key);
    const root = path.resolve(this.#root);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw AppError.badRequest('Invalid storage key.');
    }
    return target;
  }

  async put(userId: string, filename: string, data: Buffer) {
    const key = buildKey(userId, filename);
    const target = this.#resolve(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data, { mode: 0o600 });
    return { key, size: data.byteLength };
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.#resolve(key));
    } catch {
      throw AppError.notFound('That file is no longer available.');
    }
  }

  async createReadStream(key: string): Promise<NodeJS.ReadableStream> {
    const target = this.#resolve(key);
    if (!(await this.exists(key))) throw AppError.notFound('That file is no longer available.');
    return createReadStream(target);
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.#resolve(key));
    } catch (error) {
      // Already gone is a success for a delete.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.#resolve(key));
      return true;
    } catch {
      return false;
    }
  }
}

export const storage: StorageDriver = new LocalDiskStorage(env.uploadDir);

export async function ensureStorageReady(): Promise<void> {
  await fs.mkdir(env.uploadDir, { recursive: true });
}
