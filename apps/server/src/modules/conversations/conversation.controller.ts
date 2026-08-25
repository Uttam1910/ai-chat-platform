import type { Request, Response } from 'express';
import type { z } from 'zod';
import { sendData, sendNoContent } from '../../lib/http.js';
import { currentUser } from '../../middleware/auth.js';
import * as service from './conversation.service.js';
import { exportConversation } from './conversation.export.js';
import type {
  createConversationBody,
  exportQuery,
  listConversationsQuery,
  listMessagesQuery,
  updateConversationBody,
} from './conversation.schemas.js';

export async function list(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const q = req.query as unknown as z.infer<typeof listConversationsQuery>;
  const result = await service.listConversations({
    userId: user.id,
    filter: q.filter,
    projectId: q.projectId,
    cursor: q.cursor,
    limit: q.limit,
  });
  sendData(res, result.items, 200, { pageInfo: result.pageInfo });
}

export async function create(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const input = req.body as z.infer<typeof createConversationBody>;
  const conversation = await service.createConversation(user.id, {
    title: input.title,
    modelId: input.modelId,
    projectId: input.projectId ?? null,
    systemPrompt: input.systemPrompt ?? null,
  });
  sendData(res, conversation, 201);
}

export async function get(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const conversation = await service.requireConversation(user.id, req.params.id);
  sendData(res, service.serializeConversation(conversation));
}

export async function update(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const input = req.body as z.infer<typeof updateConversationBody>;
  sendData(res, await service.updateConversation(user.id, req.params.id, input));
}

export async function remove(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  await service.deleteConversation(user.id, req.params.id);
  sendNoContent(res);
}

export async function clear(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  await service.clearConversation(user.id, req.params.id);
  sendNoContent(res);
}

export async function duplicate(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  sendData(res, await service.duplicateConversation(user.id, req.params.id), 201);
}

export async function messages(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const q = req.query as unknown as z.infer<typeof listMessagesQuery>;
  const result = await service.listMessages({
    userId: user.id,
    conversationId: req.params.id,
    limit: q.limit,
    before: q.before,
  });
  sendData(res, result.items, 200, { pageInfo: result.pageInfo });
}

export async function exportOne(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const q = req.query as unknown as z.infer<typeof exportQuery>;
  const result = await exportConversation(user.id, req.params.id, q.format);

  res.setHeader('Content-Type', result.contentType);
  // `filename` is derived from a slugified title, so it cannot inject a header.
  res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
  res.send(result.body);
}
