import type { Request, Response } from 'express';
import type { z } from 'zod';
import { sendData, sendNoContent } from '../../lib/http.js';
import { currentPrincipal } from '../../middleware/principal.js';
import { assertGuestCanCreateConversation } from '../guest/guest.service.js';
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
  const principal = currentPrincipal(req);
  const q = req.query as unknown as z.infer<typeof listConversationsQuery>;
  const result = await service.listConversations({
    userId: principal.userId,
    filter: q.filter,
    projectId: q.projectId,
    cursor: q.cursor,
    limit: q.limit,
  });
  sendData(res, result.items, 200, { pageInfo: result.pageInfo });
}

export async function create(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof createConversationBody>;
  if (principal.isGuest) await assertGuestCanCreateConversation(principal.userId);
  const conversation = await service.createConversation(principal.userId, {
    title: input.title,
    modelId: input.modelId,
    projectId: input.projectId ?? null,
    systemPrompt: input.systemPrompt ?? null,
  });
  sendData(res, conversation, 201);
}

export async function get(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const conversation = await service.requireConversation(principal.userId, req.params.id);
  sendData(res, service.serializeConversation(conversation));
}

export async function update(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof updateConversationBody>;
  sendData(res, await service.updateConversation(principal.userId, req.params.id, input));
}

export async function remove(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  await service.deleteConversation(principal.userId, req.params.id);
  sendNoContent(res);
}

export async function clear(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  await service.clearConversation(principal.userId, req.params.id);
  sendNoContent(res);
}

export async function duplicate(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  sendData(res, await service.duplicateConversation(principal.userId, req.params.id), 201);
}

export async function messages(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const q = req.query as unknown as z.infer<typeof listMessagesQuery>;
  const result = await service.listMessages({
    userId: principal.userId,
    conversationId: req.params.id,
    limit: q.limit,
    before: q.before,
  });
  sendData(res, result.items, 200, { pageInfo: result.pageInfo });
}

export async function exportOne(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const q = req.query as unknown as z.infer<typeof exportQuery>;
  const result = await exportConversation(principal.userId, req.params.id, q.format);

  res.setHeader('Content-Type', result.contentType);
  // `filename` is derived from a slugified title, so it cannot inject a header.
  res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
  res.send(result.body);
}
