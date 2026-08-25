import { createRouter } from './lib/router.js';
import { prisma } from './lib/prisma.js';
import { sendData } from './lib/http.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { conversationRouter } from './modules/conversations/conversation.routes.js';
import { messageRouter } from './modules/messages/message.routes.js';
import { chatRouter } from './modules/chat/chat.routes.js';
import { modelRouter } from './modules/models/model.routes.js';
import { fileRouter } from './modules/files/file.routes.js';
import { searchRouter } from './modules/search/search.routes.js';
import { settingsRouter } from './modules/settings/settings.routes.js';
import { usageRouter } from './modules/usage/usage.routes.js';
import { projectRouter } from './modules/projects/project.routes.js';
import { guestRouter } from './modules/guest/guest.routes.js';
import { providerRegistry } from './ai/registry.js';
import { activeRunCount } from './modules/chat/run-registry.js';

export const apiRouter = createRouter();

/** Liveness — cheap, no dependencies. */
apiRouter.get('/health', (_req, res) => {
  sendData(res, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
});

/** Readiness — proves the database answers before traffic is routed here. */
apiRouter.get('/health/ready', async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  sendData(res, {
    status: 'ready',
    database: 'ok',
    providers: providerRegistry.all().map((provider) => ({
      id: provider.id,
      configured: provider.isConfigured(),
    })),
    activeRuns: activeRunCount(),
  });
});

apiRouter.use('/auth', authRouter);
apiRouter.use('/conversations', conversationRouter);
apiRouter.use('/messages', messageRouter);
apiRouter.use('/chat', chatRouter);
apiRouter.use('/models', modelRouter);
apiRouter.use('/files', fileRouter);
apiRouter.use('/search', searchRouter);
apiRouter.use('/settings', settingsRouter);
apiRouter.use('/usage', usageRouter);
apiRouter.use('/projects', projectRouter);
apiRouter.use('/guest', guestRouter);
