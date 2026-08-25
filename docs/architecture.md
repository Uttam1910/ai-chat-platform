# Architecture

## Layering

Each layer knows only the one below it. That is what keeps the chat pipeline
free of vendor detail and the vendors free of application detail.

```
Route          URL shape, HTTP verbs, middleware order
  ↓
Controller     Reads validated input, writes the response envelope
  ↓
Service        Business rules, ownership checks, transactions
  ↓
Prisma / AIService
  ↓
PostgreSQL / AIProvider
```

Two rules make the layering hold:

1. **A service never touches `req` or `res`.** It takes plain arguments and
   returns plain data, so it is callable from a route, a test, a background job
   or a future admin surface without change.
2. **Every service function that reads user data takes a `userId` and scopes its
   query by it.** There is deliberately no `getConversationById(id)` anywhere —
   that signature is the shape of the bug that leaks other people's chats.

## The AI abstraction

```
ChatService          orchestration: persistence, context, run lifecycle
    ↓
AIService            timing, structured logging, error normalisation
    ↓
ProviderRegistry     which vendors exist, which hold credentials
    ↓
AIProvider           one implementation per vendor
```

`src/ai/types/index.ts` contains no vendor names. A provider implements:

```ts
interface AIProvider {
  readonly id: string;
  readonly displayName: string;
  isConfigured(): boolean;
  listModels(): ModelDescriptor[];
  stream(request: ChatRequest): AsyncIterable<StreamEvent>;
  generate(request: ChatRequest): Promise<GenerateResult>;
}
```

### Adding a provider

1. Implement `AIProvider` in `src/ai/providers/`.
2. Map its errors onto `AppError` codes — this is the part that makes failures
   legible to users rather than leaking vendor prose.
3. Add one line to `providerRegistry` in `src/ai/registry.ts`.

Nothing else changes. The catalogue sync picks up the new models at boot, the
model selector renders them, and `resolveModel` enforces them.

### Model resolution is server-owned

The browser sends a model **id**. The server resolves it through
`resolveModel()`, which rejects unless the row exists, is enabled, and its
provider holds credentials. A request naming an unavailable model is **refused,
never silently substituted** — answering with a different model than the one
that was asked for would misattribute both the response and the usage record.

Capabilities (context window, vision, price) live in code, because they are
facts about the vendor. Operational fields (`enabled`, `sortOrder`, `isDefault`)
live in the database, so an admin surface can change them without a deploy. The
boot-time sync respects that split.

## Client architecture

```
Component        rendering and interaction only
  ↓
Hook             useChatStream, useConversations, useSettings
  ↓
API client       lib/api.ts — envelope, CSRF, typed errors
  ↓
Backend
```

**Server state lives in TanStack Query; nothing else does.** Zustand holds only
things with no server representation: the live stream buffer, the theme, and
whether the sidebar is open. Streaming text is the one piece of high-frequency
state, which is why it sits in a store rather than in component state — three
distant components need it, and passing it down would re-render the page on
every token.

The database is authoritative. When a stream ends — cleanly, cancelled, or
because the connection dropped — the client refetches the conversation rather
than trusting the tokens it happened to receive.

## Extension points

These exist because the seams were designed for them, not because they are
implemented:

| Future capability | Where it plugs in |
| --- | --- |
| More providers / models | `ProviderRegistry`, one line |
| Tool calling | `MessagePart.type` already has `TOOL_CALL` / `TOOL_RESULT` |
| Vision | Already implemented; `ChatContent` carries images |
| Reasoning traces | Already implemented; `REASONING` parts render collapsed |
| Object storage | Implement `StorageDriver`; call sites hold opaque keys |
| pgvector | Swap the retrieval query; see [rag.md](rag.md) |
| Team workspaces | `Project` is the seam; conversations already belong to one |
| Admin surface | Services take plain arguments; `FeatureFlag` table exists |
| Billing / quotas | `UsageRecord` carries per-request tokens, cost and provider |
| Horizontal scaling | `RunRegistry` is the one piece of per-process state |

## Deliberate non-goals

- **No repository layer.** Prisma is already a data-access abstraction;
  wrapping it in pass-through methods would be ceremony, not architecture.
- **No shared types package.** The API surface is small and stable, so the web
  app declares its own wire types. If it grows, generate them from the server's
  Zod schemas rather than letting two hand-written copies drift.
- **No message virtualisation yet.** Messages are paged (100 at a time) and
  rendering is memoised per message. Virtualisation buys little until a single
  conversation runs to thousands of turns, and it costs correct scroll anchoring
  during streaming.
