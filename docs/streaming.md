# Streaming

## Why SSE, opened with a POST

The traffic is one-directional, so a duplex channel buys nothing. SSE is plain
HTTP: proxies, load balancers and HTTP/2 handle it without special
configuration, and it can be tested with `curl`.

`EventSource` cannot issue a POST or set a CSRF header, and the prompt belongs
in a request body rather than a URL. So the client opens the stream with `fetch`
and reads the body with a small SSE parser (`src/lib/sse.ts`) that is correct
across arbitrary chunk boundaries — a TCP read can split an event anywhere,
including mid-JSON and between the two newlines that terminate it.

## Lifecycle

```
POST /api/chat/stream
  │
  ├─ resolve model (server-side; rejects an unavailable id)
  ├─ TRANSACTION: create the user message + an empty assistant message
  │                and bump the conversation counters
  ├─ bind attachments (re-verifying ownership of every file id)
  ├─ register a Run and return immediately
  │
  └─ SSE: start → ready → delta* → reasoning* → usage → title? → done | error
```

Both message rows are written **before a single token is requested**. That
ordering is what makes the stream recoverable: if the process dies mid-answer,
the conversation still contains the question and a message that can be marked
failed, instead of silently losing the turn.

### Events

| Event | Payload |
| --- | --- |
| `start` | `runId`, the conversation, and both new messages |
| `ready` | The stream is attached and live |
| `delta` | `{ text }` — an increment of the answer |
| `reasoning` | `{ text }` — an increment of the reasoning trace |
| `usage` | Token counts, and whether the provider reported them |
| `title` | An auto-generated conversation title |
| `done` | `COMPLETE` or `CANCELLED`, plus finish reason and latency |
| `error` | A curated code and message, and whether partial text was kept |

`title` is emitted **before** `done`, because `done` closes the stream and
anything after it would never arrive. By that point the answer has fully
streamed, so the only thing waiting is the sidebar label — and the call is
bounded at 8 s so a slow title cannot hold the run open.

## A run outlives its request

This is the central design decision. `RunRegistry` keeps generation alive
independently of the HTTP request that started it, which is what makes three
things work:

**A refresh mid-answer does not lose the answer.** The client remembers the
`runId` in `sessionStorage` and re-attaches with
`GET /api/chat/runs/:runId/stream`. The run replays everything it has buffered
so far, then continues live — the reader sees the answer from the beginning, not
from wherever they happened to rejoin.

**Losing the connection does not lose the work.** A disconnected client detaches
its listener; the run carries on to completion and the finished message still
lands in the database. The next page load simply shows it.

**Stop is a deliberate act.** `POST /api/chat/runs/:runId/cancel` aborts the
provider stream and commits whatever was produced as `CANCELLED` — not as a
silent gap. The client calls cancel *first*, then aborts its own reader, so the
partial answer is committed rather than abandoned by a dropped socket.

## Failure handling

| Failure | Behaviour |
| --- | --- |
| Provider 429 / 5xx | Mapped to a typed `AppError`; the message is marked `ERROR` with a retryable flag, and the partial answer is kept |
| Provider timeout | `PROVIDER_TIMEOUT`, retryable |
| Context too large | `CONTEXT_TOO_LARGE` — but history is trimmed to fit first, so this should be rare |
| Client disconnect | Generation continues; the message still commits |
| User cancels | `CANCELLED`, partial answer kept, usage recorded |
| Process dies mid-run | The message is left `STREAMING`; the client reconciles from the database on next load |
| Duplicate regenerate | Rejected with `409` while a run for that message is live |

Partial output is **always kept**. A half answer the reader can see and continue
from is more useful than an empty bubble, and discarding it silently loses work
the user already paid for.

## Persistence during a stream

Writing per token would be absurd, and writing only at the end would lose
everything on a crash. Deltas are flushed every ~700 ms or ~400 characters,
whichever comes first, and the writer stores the **whole accumulated text**
rather than appending fragments — so a dropped write is corrected by the next
one instead of leaving a hole.

Reasoning occupies part position 0 and the answer position 1, matching the order
they are displayed in.

## Scaling beyond one process

`RunRegistry` is per-process, which means a re-attach must reach the instance
that owns the run. Today that is the only piece of cross-request state in the
server. For multiple instances, either pin by `runId` at the load balancer, or
replace the registry's `EventEmitter` with Redis pub/sub — the interface is
already the seam.
