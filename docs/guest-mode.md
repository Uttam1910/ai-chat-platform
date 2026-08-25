# Guest mode

A visitor can open Atlas and start chatting immediately. They get the same chat
surface, the same streaming pipeline and the same models an account holder
would — for a configurable number of messages, after which they are invited to
create an account, and their conversation goes with them.

## The central decision: guests are users, but not principals

A guest session owns a **shadow `User` row** with `kind = GUEST`. Their
conversations, messages, parts, attachments and usage records hang off it
exactly as an account holder's do.

That was chosen over a parallel `GuestConversation` / `GuestMessage` hierarchy
for one reason: **a second ownership system is where cross-tenant bugs live.**
Every service already scopes by `userId`, and there is deliberately no
`findById` that omits the owner. Reusing that gate means guest isolation is
enforced by the same code that was already tested — one gate, exercised by both
kinds of caller — instead of a second implementation that has to be kept in
step with the first.

The distinction that *is* preserved is identity:

```
loadSession  →  req.user     (account holder)
loadGuest    →  req.guest    (anonymous visitor)   ← never sets req.user
```

Because `req.user` stays empty for a guest, **`requireAuth` keeps rejecting them
everywhere it did before**. Guest access is an addition to the authorization
model, not a hole in it: routes opt in with `requirePrincipal`, and everything
that did not opt in stays shut. Settings, projects, files, usage, search and the
whole `/auth` surface are still account-only, and the isolation tests assert it.

The database enforces the split too. Two CHECK constraints make it structurally
impossible for a guest row to hold credentials:

```sql
CHECK (kind <> 'REGISTERED' OR (email IS NOT NULL AND password_hash IS NOT NULL))
CHECK (kind <> 'GUEST'      OR (email IS NULL     AND password_hash IS NULL))
```

A guest can never acquire a password and become sign-in-able, even through a bug
or a manual `UPDATE`.

## Sessions

Identical in shape to `session.service.ts`: an opaque 256-bit token in an
HttpOnly cookie, with only its SHA-256 hash persisted.

- Nothing about the identity is client-supplied or client-readable, so a guest
  id cannot be forged, guessed from another guest's, or edited in devtools.
- Sessions expire (`GUEST_SESSION_TTL_HOURS`), and can be revoked.
- A **migrated** session is spent: `resolveGuestSession` rejects it, so a
  replayed cookie cannot resurrect a second anonymous identity.

Sessions are minted **on the first message**, not on page load — and only after
the request body has validated. A crawler, a preflight or a malformed request
leaves no row behind.

## The message limit

`GUEST_MESSAGE_LIMIT` accepted messages, counted on the server, in a column on
`guest_sessions`. Consumption is a single conditional UPDATE:

```sql
UPDATE guest_sessions
   SET message_count = message_count + 1
 WHERE id = $1 AND revoked_at IS NULL AND migrated_at IS NULL
   AND expires_at > now() AND message_count < $limit
RETURNING message_count
```

Race-free by construction: two tabs pressing send simultaneously cannot both
read `9` and both proceed — the second statement matches zero rows and is
refused. No advisory lock, no read-then-write. A test fires six concurrent
requests against one remaining message and asserts exactly one succeeds.

It cannot be bypassed by refreshing, opening a tab, editing `localStorage`,
posting a forged `guestSessionId` in the body, or calling the API directly:
identity comes from the cookie's hash and the count lives on the server.
Becoming a genuinely new visitor does get a new allowance — that is what the
per-IP rate limit bounds.

**Regeneration, continuation and editing are metered too.** Each is a real call
to the provider, and leaving them free would be an unlimited-answers loop.

### Failed requests are not charged

The allowance is spent through a `MessageQuota` — an interface `ChatService`
understands without knowing what a guest is:

```ts
interface MessageQuota {
  consume(): Promise<void>;
  refund(reason: string): Promise<void>;
}
```

`consume()` runs only after ownership, model resolution and validation have all
passed, so a rejected request costs nothing. `refund()` runs when a consumed
request produced **no output at all** — the provider was unreachable, refused,
or died before the first token — and when the turn could not be persisted.

Partial output is *not* refunded: the provider billed us and the reader got
something they can use. That line is drawn deliberately and stated in the code.

The same interface is the seam for free/pro tiers later; account holders pass no
quota at all and take exactly the code path they did before guest mode existed.

## Model policy

A guest never chooses. Any `modelId` in the request body is **ignored** and
`resolveGuestModel()` decides — `GUEST_MODEL_ID` if set, otherwise the server
default. Letting an anonymous caller pick the most expensive model on the menu
is an obvious way to burn budget, so the picker is hidden and the server does
not read the field. `GET /api/models` returns only the model a guest will
actually be served, so the UI never advertises a choice they do not have.

## Conversion

| Path | Behaviour | Why |
| --- | --- | --- |
| **Registration** | Migrates automatically | The account did not exist a moment ago, so the guest data cannot belong to anyone else. The conversation is *why* they signed up; asking would be a question with one sensible answer. |
| **Sign-in** | Offers, and waits for a click | An existing account may be signed into on a shared or borrowed machine, where the conversation on screen is someone else's. Silently attaching it would be a data leak dressed as a convenience. |

`POST /api/guest/migrate` requires `confirm: true`, so a stray call can never
claim a session by accident.

### What migration does

Nothing is copied — rows are **reassigned**. Same conversation ids, same message
ids, same sequences, same timestamps, same parts. Copying would risk drift and
duplication; reassignment cannot, and it means the URL the visitor had open
still resolves once the conversation is theirs. The UI relies on that: after
registering they are returned to the exact conversation they were reading, not
dropped on a blank new chat.

Everything happens in one transaction, which:

1. Takes a `SELECT … FOR UPDATE` row lock on the guest session.
2. Returns `alreadyMigrated` if `migrated_at` is set — this is what makes a
   double-submitted registration or a refresh a no-op rather than a second
   migration.
3. Refuses unless the target is an **active, registered** account, so a guest
   cannot claim another guest's data.
4. Reassigns conversations, attachments and usage records; drops any stray
   guest settings row.
5. Marks the session spent, then deletes the shadow user.

The delete is last and the reassignment list must be exhaustive — anything
missed would be cascade-deleted. The tests assert the counts add up and that no
orphans remain, so an incomplete list fails loudly rather than losing data.

Concurrency is covered directly: five simultaneous migrations of one session
produce exactly one `migrated: true` and four `alreadyMigrated: true`.

## Cleanup

`pruneGuestSessions()` runs hourly in-process, alongside the existing session
prune. It deletes sessions that are expired, revoked or migrated **and** past
`GUEST_RETENTION_HOURS` on top of that — live sessions are never touched.

Deleting the shadow user cascades to its conversations, messages, parts,
attachments and usage, so one delete disposes of everything a departed visitor
left behind. The delete is guarded on `kind: 'GUEST'`, so a mis-set foreign key
could never take a real account with it.

It is a plain function with no request context, so moving it to a worker or a
cron job needs no change to the function itself — only to what calls it.

## Streaming parity

Guests use the same `RunRegistry`, so they get the same behaviour, not a weaker
one:

- A refresh mid-answer re-attaches and **replays the answer from the beginning**.
- A dropped connection does not lose the answer — it finishes and persists.
- Stop commits the partial answer as `CANCELLED`.

Run ownership is checked against `principal.userId`, which for a guest is their
shadow user — the same check, no second path. Tests assert a guest cannot cancel
or attach to another guest's run.

## Rate limiting

The message limit stops one visitor consuming a lot; rate limiting stops them
consuming it *quickly*, and stops the obvious workaround of minting fresh
sessions.

| Surface | Key | Default |
| --- | --- | --- |
| API baseline | user id → **guest session** → IP | 300/min |
| Guest completions | IP | 15/min |
| Guest session & migration | IP | 10/min |

The baseline limiter keys by guest session once one exists. Keying every
anonymous caller by IP would put an entire office, university or mobile carrier
behind one bucket, and the first busy visitor would lock out everyone else on
the same address.

## What a guest does not get

Chat, new chat, their session's conversations, and one model. Not: file
uploads, projects, search, settings, cross-device history, or a model picker.
Each is refused by `requireAuth` at the route, not hidden in the UI and hoped
for — and the UI does not offer affordances that would fail, which is why the
attach button and model picker are absent rather than disabled.
