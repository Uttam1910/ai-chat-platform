import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { logger } from '../../lib/logger.js';

/**
 * In-flight generation runs.
 *
 * A run outlives the HTTP request that started it. That is what makes three
 * things work:
 *   1. A browser refresh mid-answer can re-attach and keep watching.
 *   2. Losing the connection does not lose the answer — generation continues
 *      and the finished message still lands in the database.
 *   3. "Stop" is an explicit action (cancel the run) rather than an accident of
 *      the socket closing.
 *
 * State is per-process. A multi-instance deployment needs a shared bus; the
 * `RunRegistry` interface is the seam where Redis pub/sub would slot in
 * (see docs/streaming.md).
 */

export type RunEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'usage'; inputTokens: number | null; outputTokens: number | null; reported: boolean }
  | { type: 'title'; title: string }
  | { type: 'done'; status: 'COMPLETE' | 'CANCELLED'; finishReason: string; latencyMs: number }
  | { type: 'error'; code: string; message: string; retryable: boolean; hasPartialText: boolean };

export interface Run {
  id: string;
  userId: string;
  conversationId: string;
  messageId: string;
  startedAt: number;
  abort: AbortController;
  /** Everything emitted so far, replayed to a late subscriber. */
  text: string;
  reasoning: string;
  finished: boolean;
  terminal: RunEvent | null;
  emitter: EventEmitter;
  cancelledByUser: boolean;
}

const runs = new Map<string, Run>();
const runsByMessage = new Map<string, string>();

/** Finished runs linger briefly so a reconnect can still collect the tail. */
const RETENTION_MS = 60_000;

export function createRun(input: {
  userId: string;
  conversationId: string;
  messageId: string;
}): Run {
  const run: Run = {
    id: randomUUID(),
    userId: input.userId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    startedAt: Date.now(),
    abort: new AbortController(),
    text: '',
    reasoning: '',
    finished: false,
    terminal: null,
    emitter: new EventEmitter(),
    cancelledByUser: false,
  };
  // Many tabs may watch one run.
  run.emitter.setMaxListeners(50);

  runs.set(run.id, run);
  runsByMessage.set(input.messageId, run.id);
  return run;
}

export function getRun(runId: string): Run | undefined {
  return runs.get(runId);
}

export function getRunByMessage(messageId: string): Run | undefined {
  const runId = runsByMessage.get(messageId);
  return runId ? runs.get(runId) : undefined;
}

export function publish(run: Run, event: RunEvent): void {
  if (event.type === 'text') run.text += event.text;
  if (event.type === 'reasoning') run.reasoning += event.text;
  run.emitter.emit('event', event);
}

export function finishRun(run: Run, terminal: RunEvent): void {
  if (run.finished) return;
  run.finished = true;
  run.terminal = terminal;
  run.emitter.emit('event', terminal);
  run.emitter.emit('finished');

  const timer = setTimeout(() => {
    runs.delete(run.id);
    runsByMessage.delete(run.messageId);
  }, RETENTION_MS);
  timer.unref?.();
}

/**
 * Subscribe to a run, replaying whatever it has already produced.
 *
 * The replay is what lets a refreshed tab show the whole answer instead of
 * joining halfway through.
 */
export function subscribe(
  run: Run,
  listener: (event: RunEvent) => void,
  options: { replay?: boolean } = {},
): () => void {
  if (options.replay !== false) {
    if (run.reasoning) listener({ type: 'reasoning', text: run.reasoning });
    if (run.text) listener({ type: 'text', text: run.text });
    if (run.finished && run.terminal) {
      listener(run.terminal);
      return () => undefined;
    }
  }

  run.emitter.on('event', listener);
  return () => run.emitter.off('event', listener);
}

/** Explicit user cancellation. Ownership is verified by the caller. */
export function cancelRun(run: Run): boolean {
  if (run.finished) return false;
  run.cancelledByUser = true;
  run.abort.abort();
  logger.debug({ runId: run.id, messageId: run.messageId }, 'run cancelled by user');
  return true;
}

/** Test/shutdown helper — abort everything still generating. */
export function abortAllRuns(): void {
  for (const run of runs.values()) {
    if (!run.finished) run.abort.abort();
  }
}

export function activeRunCount(): number {
  let count = 0;
  for (const run of runs.values()) if (!run.finished) count += 1;
  return count;
}
