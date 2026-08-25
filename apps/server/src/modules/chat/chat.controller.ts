import type { Request, Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { currentPrincipal } from '../../middleware/principal.js';
import { quotaFor } from '../guest/guest.quota.js';
import { assertGuestCanCreateConversation, resolveGuestModel } from '../guest/guest.service.js';
import * as service from './chat.service.js';
import { openSseStream } from './sse.js';
import { cancelRun, getRun, subscribe, type Run, type RunEvent } from './run-registry.js';
import type { continueBody, editBody, regenerateBody, sendMessageBody } from './chat.schemas.js';

/**
 * Chat endpoints.
 *
 * Everything that can fail synchronously — validation, model resolution,
 * ownership — is resolved *before* the SSE stream opens, so those failures are
 * ordinary JSON errors the client can handle uniformly. Once the stream is
 * open, failures arrive as an `error` event instead.
 */

function pipeRunToResponse(req: Request, res: Response, result: service.StartRunResult): void {
  const stream = openSseStream(req, res);

  stream.send('start', {
    runId: result.run.id,
    conversation: result.conversation,
    userMessage: result.userMessage,
    assistantMessage: result.assistantMessage,
  });

  attach(stream, result.run);
}

function attach(stream: ReturnType<typeof openSseStream>, run: Run): void {
  const unsubscribe = subscribe(run, (event: RunEvent) => {
    if (stream.closed) {
      unsubscribe();
      return;
    }

    switch (event.type) {
      case 'text':
        stream.send('delta', { text: event.text });
        break;
      case 'reasoning':
        stream.send('reasoning', { text: event.text });
        break;
      case 'usage':
        stream.send('usage', event);
        break;
      case 'title':
        stream.send('title', { title: event.title });
        break;
      case 'done':
        stream.send('done', {
          messageId: run.messageId,
          status: event.status,
          finishReason: event.finishReason,
          latencyMs: event.latencyMs,
        });
        unsubscribe();
        stream.close();
        break;
      case 'error':
        stream.send('error', {
          messageId: run.messageId,
          code: event.code,
          message: event.message,
          retryable: event.retryable,
          hasPartialText: event.hasPartialText,
        });
        unsubscribe();
        stream.close();
        break;
    }
  });

  // A disconnected client detaches the listener but never aborts the run — the
  // answer keeps generating and still lands in the database.
  stream.send('ready', { runId: run.id, messageId: run.messageId });
}

export async function stream(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof sendMessageBody>;

  if (principal.isGuest) {
    if (input.attachmentIds?.length) {
      throw new AppError('GUEST_LIMIT_REACHED', 'Create a free account to attach files.');
    }
    // Cap the number of temporary conversations one visitor accumulates.
    if (!input.conversationId) {
      await assertGuestCanCreateConversation(principal.userId);
    }
  }

  const result = await service.sendMessage({
    userId: principal.userId,
    conversationId: input.conversationId,
    text: input.message,
    // A guest's `modelId` is ignored entirely — the server picks it.
    modelId: principal.isGuest ? undefined : input.modelId,
    attachmentIds: principal.isGuest ? undefined : input.attachmentIds,
    quota: quotaFor(principal),
    resolveModelOverride: principal.isGuest ? resolveGuestModel : undefined,
  });

  pipeRunToResponse(req, res, result);
}

export async function regenerate(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof regenerateBody>;
  const result = await service.regenerate({
    userId: principal.userId,
    messageId: input.messageId,
    modelId: principal.isGuest ? undefined : input.modelId,
    quota: quotaFor(principal),
    resolveModelOverride: principal.isGuest ? resolveGuestModel : undefined,
  });
  pipeRunToResponse(req, res, result);
}

export async function continueResponse(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof continueBody>;
  const result = await service.continueGeneration({
    userId: principal.userId,
    messageId: input.messageId,
    quota: quotaFor(principal),
    resolveModelOverride: principal.isGuest ? resolveGuestModel : undefined,
  });
  pipeRunToResponse(req, res, result);
}

export async function edit(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const input = req.body as z.infer<typeof editBody>;
  const result = await service.editAndResend({
    userId: principal.userId,
    messageId: input.messageId,
    text: input.message,
    modelId: principal.isGuest ? undefined : input.modelId,
    quota: quotaFor(principal),
    resolveModelOverride: principal.isGuest ? resolveGuestModel : undefined,
  });
  pipeRunToResponse(req, res, result);
}

/**
 * Re-attach to a run in progress.
 *
 * Used after a browser refresh: the buffered text is replayed first, then live
 * deltas continue. This is a GET so it also works with `EventSource`.
 */
export async function attachToRun(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const run = getRun(req.params.runId);

  if (!run) {
    throw AppError.notFound('That response is no longer streaming. Reload the conversation to see it.');
  }
  await service.requireRunOwnership(principal.userId, run);

  const stream = openSseStream(req, res);
  stream.send('start', { runId: run.id, messageId: run.messageId, resumed: true });
  attach(stream, run);
}

/** Explicit "stop generating". */
export async function cancel(req: Request, res: Response): Promise<void> {
  const principal = currentPrincipal(req);
  const run = getRun(req.params.runId);

  if (!run) {
    // Already finished — the desired end state, so this is not an error.
    sendData(res, { cancelled: false, reason: 'not_running' });
    return;
  }
  await service.requireRunOwnership(principal.userId, run);

  sendData(res, { cancelled: cancelRun(run) });
}
