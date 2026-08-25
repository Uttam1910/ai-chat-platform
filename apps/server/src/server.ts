import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { connectDatabase, disconnectDatabase } from './lib/prisma.js';
import { syncModelCatalog } from './ai/services/model-catalog.service.js';
import { providerRegistry } from './ai/registry.js';
import { ensureStorageReady } from './storage/storage.js';
import { pruneExpiredSessions } from './modules/auth/session.service.js';
import { pruneGuestSessions } from './modules/guest/guest.service.js';
import { abortAllRuns, activeRunCount } from './modules/chat/run-registry.js';

/**
 * Process entry point.
 *
 * Boot order matters: the database, storage and model catalogue are all proven
 * before the port is opened, so a container that reports "listening" is
 * genuinely able to serve traffic.
 */

const SESSION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  await connectDatabase();
  await ensureStorageReady();
  await syncModelCatalog();

  const configured = providerRegistry.available().map((provider) => provider.id);
  if (configured.length === 0) {
    logger.warn(
      'No AI provider is configured. Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env — ' +
        'chat requests will fail until one is present.',
    );
  } else {
    logger.info({ providers: configured }, 'AI providers ready');
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, `Atlas API listening on :${env.PORT}`);
  });

  // Long-lived SSE connections need generous timeouts, and the socket must not
  // be reaped mid-answer.
  server.headersTimeout = 65_000;
  server.requestTimeout = 0;
  server.keepAliveTimeout = 61_000;

  const prune = setInterval(() => {
    void pruneExpiredSessions().catch((error) =>
      logger.warn({ err: error }, 'session prune failed'),
    );
    // Guest data is temporary by definition. Deleting the shadow user cascades
    // to its conversations, messages and usage, so one pass disposes of
    // everything a departed visitor left behind. Written as a plain function
    // with no request context so it can move to a worker unchanged.
    void pruneGuestSessions().catch((error) =>
      logger.warn({ err: error }, 'guest prune failed'),
    );
  }, SESSION_PRUNE_INTERVAL_MS);
  prune.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal, activeRuns: activeRunCount() }, 'shutting down');

    clearInterval(prune);
    abortAllRuns();
    server.close();

    // A hard ceiling so a stuck connection cannot block a deploy forever.
    const timer = setTimeout(() => {
      logger.warn('forcing exit after shutdown timeout');
      process.exit(1);
    }, 10_000);
    timer.unref();

    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception');
    void shutdown('uncaughtException');
  });
}

main().catch((error) => {
  logger.fatal({ err: error }, 'server failed to start');
  process.exit(1);
});
