import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Environment loading and validation.
 *
 * The process refuses to start when a required variable is missing or
 * malformed. Failing at boot is far cheaper than discovering a bad secret on
 * the first production request.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** Walk up from a starting directory looking for the repo-root env file. */
function findEnvFile(filename: string): string | null {
  let dir = here;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, filename);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Env files are layered, highest precedence first. `dotenv` never overwrites a
 * variable that is already set, so loading in this order means a machine-local
 * override wins over the committed defaults, and a real environment variable
 * wins over both.
 *
 *   .env.<mode>.local   machine-specific, git-ignored
 *   .env.<mode>         committed defaults for that mode (e.g. test)
 *   .env.local          machine-specific, any mode, git-ignored
 *   .env                the developer's own configuration
 */
const mode = process.env.NODE_ENV ?? 'development';
const candidates = [`.env.${mode}.local`, `.env.${mode}`, '.env.local', '.env'];

const loadedEnvFiles: string[] = [];
for (const name of candidates) {
  const found = findEnvFile(name);
  if (found) {
    dotenv.config({ path: found });
    loadedEnvFiles.push(found);
  }
}
const envPath = loadedEnvFiles[0] ?? null;

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

const optionalKey = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  AUTH_SECRET: z
    .string()
    .min(32, 'AUTH_SECRET must be at least 32 characters — generate with `openssl rand -base64 48`'),

  APP_URL: z.string().url().default('http://localhost:5173'),
  API_URL: z.string().url().default('http://localhost:4000'),

  ANTHROPIC_API_KEY: optionalKey,
  OPENAI_API_KEY: optionalKey,
  ENABLE_DEV_PROVIDER: booleanish.default(false),

  EMBEDDING_PROVIDER: z.enum(['openai', 'none']).default('openai'),
  EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),

  // --- Guest mode --------------------------------------------------------
  GUEST_MODE_ENABLED: booleanish.default(true),
  /// Accepted messages allowed before an account is required.
  GUEST_MESSAGE_LIMIT: z.coerce.number().int().positive().max(1000).default(10),
  GUEST_SESSION_TTL_HOURS: z.coerce.number().int().positive().max(24 * 30).default(24),
  /// How long a spent or expired guest session (and its data) is retained
  /// before the cleanup pass removes it.
  GUEST_RETENTION_HOURS: z.coerce.number().int().positive().max(24 * 90).default(72),
  /// Caps the number of temporary conversations one visitor can create.
  GUEST_MAX_CONVERSATIONS: z.coerce.number().int().positive().max(100).default(5),
  /// Pins guests to one model. Unset means "the server default model".
  /// A guest never chooses their own model — see guest.service.ts.
  GUEST_MODEL_ID: optionalKey,

  SESSION_TTL_DAYS: z.coerce.number().int().positive().max(365).default(30),
  COOKIE_SECURE: booleanish.default(false),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),

  UPLOAD_DIR: z.string().default('./storage/uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),
  MAX_ATTACHMENTS_PER_MESSAGE: z.coerce.number().int().positive().max(20).default(6),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(40),
  /// Guests get a tighter budget than signed-in users: an anonymous caller is
  /// cheaper to create and therefore cheaper to abuse.
  GUEST_CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(15),
  /// Caps how fast one address can mint new guest sessions, which is the
  /// obvious way to try to farm free messages.
  GUEST_SESSION_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  • ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  // Written straight to stderr: the logger itself depends on this config.
  process.stderr.write(
    `\nInvalid environment configuration:\n${details}\n\n` +
      `Env files loaded: ${loadedEnvFiles.length > 0 ? loadedEnvFiles.join(', ') : '(none found)'}\n` +
      `See .env.example for the full list.\n\n`,
  );
  process.exit(1);
}

const raw = parsed.data;

/** `none` when the SameSite=None + Secure pairing would be rejected by browsers. */
if (raw.COOKIE_SAMESITE === 'none' && !raw.COOKIE_SECURE) {
  process.stderr.write('\nCOOKIE_SAMESITE=none requires COOKIE_SECURE=true.\n\n');
  process.exit(1);
}

export const env = {
  ...raw,
  isProduction: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  isDevelopment: raw.NODE_ENV === 'development',
  /** Absolute upload root; relative paths resolve against the server package. */
  uploadDir: path.isAbsolute(raw.UPLOAD_DIR)
    ? raw.UPLOAD_DIR
    : path.resolve(process.cwd(), raw.UPLOAD_DIR),
  sessionTtlMs: raw.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
  guestSessionTtlMs: raw.GUEST_SESSION_TTL_HOURS * 60 * 60 * 1000,
  guestRetentionMs: raw.GUEST_RETENTION_HOURS * 60 * 60 * 1000,
  envFilePath: envPath,
  envFilePaths: loadedEnvFiles,
} as const;

export type Env = typeof env;

/** Provider keys never leave the server; this only reports *whether* one exists. */
export const configuredProviders = {
  anthropic: Boolean(env.ANTHROPIC_API_KEY),
  openai: Boolean(env.OPENAI_API_KEY),
  dev: env.ENABLE_DEV_PROVIDER && !env.isProduction,
} as const;
