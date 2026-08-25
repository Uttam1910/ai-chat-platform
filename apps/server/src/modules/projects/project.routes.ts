import { createRouter } from '../../lib/router.js';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { sendData, sendNoContent } from '../../lib/http.js';
import { requireProject } from '../conversations/conversation.service.js';
import { createProjectBody, updateProjectBody, uuidParam } from '../conversations/conversation.schemas.js';

/**
 * Projects — the workspace foundation.
 *
 * Kept deliberately small: a name, a colour and an optional shared system
 * prompt, with conversations able to belong to one. That is enough to be useful
 * today and is the extension point for team workspaces later, without
 * pre-building permissions nobody has asked for.
 */
export const projectRouter = createRouter();

projectRouter.use(requireAuth);

projectRouter.get('/', async (req, res) => {
  const user = currentUser(req);
  const projects = await prisma.project.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'asc' },
    include: {
      _count: { select: { conversations: { where: { deletedAt: null } } } },
    },
  });

  sendData(
    res,
    projects.map((project) => ({
      id: project.id,
      name: project.name,
      color: project.color,
      systemPrompt: project.systemPrompt,
      conversationCount: project._count.conversations,
      createdAt: project.createdAt.toISOString(),
    })),
  );
});

projectRouter.post('/', validate({ body: createProjectBody }), async (req, res) => {
  const user = currentUser(req);
  const input = req.body as z.infer<typeof createProjectBody>;
  const project = await prisma.project.create({
    data: {
      userId: user.id,
      name: input.name,
      color: input.color,
      systemPrompt: input.systemPrompt ?? null,
    },
  });
  sendData(res, { ...project, createdAt: project.createdAt.toISOString() }, 201);
});

projectRouter.patch(
  '/:id',
  validate({ params: uuidParam, body: updateProjectBody }),
  async (req, res) => {
    const user = currentUser(req);
    await requireProject(user.id, req.params.id);
    const input = req.body as z.infer<typeof updateProjectBody>;
    const project = await prisma.project.update({ where: { id: req.params.id }, data: input });
    sendData(res, { ...project, createdAt: project.createdAt.toISOString() });
  },
);

projectRouter.delete('/:id', validate({ params: uuidParam }), async (req, res) => {
  const user = currentUser(req);
  await requireProject(user.id, req.params.id);
  // Conversations survive; the FK is SetNull so they simply leave the project.
  await prisma.project.delete({ where: { id: req.params.id } });
  sendNoContent(res);
});
