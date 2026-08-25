import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.js';
import { logger } from './logger.js';

/**
 * A single PrismaClient per process. In dev the module is re-evaluated on every
 * hot reload, so the instance is parked on `globalThis` to avoid exhausting the
 * Postgres connection pool.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      env.LOG_LEVEL === 'trace'
        ? [{ emit: 'event', level: 'query' }, 'warn', 'error']
        : ['warn', 'error'],
  });

if (env.LOG_LEVEL === 'trace') {
  // @ts-expect-error — the query event is only typed when `log` is a literal.
  prisma.$on('query', (event: { query: string; duration: number }) => {
    logger.trace({ query: event.query, durationMs: event.duration }, 'prisma query');
  });
}

if (!env.isProduction) globalForPrisma.prisma = prisma;

export async function connectDatabase(): Promise<void> {
  try {
    await prisma.$connect();
    logger.info('database connected');
  } catch (error) {
    logger.fatal({ err: error }, 'database connection failed');
    throw error;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}

export type { Prisma } from '@prisma/client';
