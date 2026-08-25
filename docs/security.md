# Security

## Data ownership

A user must never reach another user's conversations, messages, files, usage or
settings. The mechanism is deliberately boring: **every service function that
reads user data takes a `userId` and scopes its query by it.** There is no
`findById` that omits the owner, so a route cannot accidentally call one.

Cross-user access answers **404, not 403** — a 403 would confirm the id exists.

`tests/integration/authorization.test.ts` asserts this across every route that
touches user data: read, list, update, delete, export, search, post-into,
regenerate, continue, edit, file download, file attach, and project assignment.
Each is a distinct code path, and it only takes one that forgot the filter.

## Guests

Guest mode widened *which callers* chat routes accept. It did not widen what any
of them can reach.

- A guest is never an authenticated principal: `req.user` stays empty, so
  `requireAuth` rejects them on every account-only route exactly as before.
- Guest conversations hang off a shadow `User` row, so they pass through the
  **same** ownership gate as everyone else — one implementation, not two.
- Guest identity is an opaque token in an HttpOnly cookie, stored hashed. It
  cannot be forged, guessed, or edited client-side.
- Two CHECK constraints make it impossible for a guest row to hold credentials,
  so no guest can ever become sign-in-able.
- The message limit is a server-side counter spent by a conditional UPDATE, so
  it is race-free and cannot be bypassed from the browser.
- Cleanup deletes only rows guarded on `kind = 'GUEST'`.

`tests/integration/guest-isolation.test.ts` asserts guest→guest, guest→account
and account→guest isolation across every route that touches user data.
Full design: [guest-mode.md](guest-mode.md).

## Authentication

- **Sign-in paths filter on `kind`** as well as relying on the CHECK
  constraints and a NULL email, so a guest row can never be resolved by a
  credential lookup.
- **Passwords** are hashed with **scrypt** (N=2¹⁵, r=8, p=1) from Node's
  standard library — memory-hard, no native build step. Parameters and salt are
  stored alongside the digest, so the cost can be raised later without
  invalidating existing hashes.
- **Sessions** are opaque 256-bit tokens in an HttpOnly cookie. The database
  stores only a SHA-256 hash, so a database dump cannot be replayed as live
  sessions. Sessions are individually revocable, which a stateless JWT is not.
- **Timing** — an unknown email still pays the cost of a real password
  verification, so the endpoint cannot be used to enumerate accounts.
- **Reset tokens** are single-use, hashed at rest, and expire in one hour.
  Requesting a reset always returns the same response.
- Changing a password revokes every other session.

Nothing about the session is readable from JavaScript, so there is no token for
a script injection to steal.

## CSRF

Session cookies are `SameSite=Lax`, which already blocks cross-site form posts —
but that is a browser behaviour, not a server guarantee. The server additionally
requires an `X-CSRF-Token` header echoing a non-HttpOnly cookie. A cross-origin
page can cause the cookie to be *sent* but cannot *read* it, so it cannot produce
the matching header. The token is issued on the first request, so sign-in is
protected too.

## Input validation

Every request body, query and path parameter is parsed with a Zod schema, and
the parsed result **replaces** the raw input — handlers work with typed, coerced,
whitelisted data and never touch `req.body` directly. Unknown fields are dropped
rather than passed through to Prisma.

## Uploads

The most dangerous input surface, so it is layered:

1. An **allow-list** of types, never a block-list.
2. Size caps at the multer layer and again in the service.
3. **Content sniffing** — the declared `Content-Type` is a hint only. The actual
   bytes are inspected, and text formats (which have no magic bytes) must decode
   as clean UTF-8 with no NUL bytes. Renaming `payload.exe` to `notes.txt` does
   not get it through.
4. Storage keys are `<userId>/<uuid><ext>`; the original filename never touches
   the filesystem, which removes path traversal and collision as a class of bug.
   The display name is sanitised to a basename before storage.
5. Downloads are always `Content-Disposition: attachment` with `nosniff` and
   `Content-Security-Policy: default-src 'none'; sandbox`, so a stored HTML or
   SVG file cannot execute in the application's origin.

## XSS

Model output is rendered by `react-markdown`, which builds a React tree from an
AST and never sets `dangerouslySetInnerHTML`. Raw HTML is not enabled. A
response containing `<script>` renders as text — asserted in
`MessageItem.test.tsx`.

The one intentional `dangerouslySetInnerHTML` is the search snippet, which comes
from Postgres `ts_headline`. Its output is escaped before the `<mark>` tags are
re-enabled, so only that one tag survives.

## Transport and headers

`helmet` sets a restrictive CSP (`default-src 'self'`, `object-src 'none'`,
`frame-ancestors 'none'`), `nosniff`, `strict-origin-when-cross-origin`, and —
when `COOKIE_SECURE=true` — HSTS.

CORS uses an explicit allow-list; the origin is echoed only when it matches.
In production the SPA is served from the server's own origin, so cookies stay
first-party and CORS is not involved at all.

## Rate limiting

| Surface | Default |
| --- | --- |
| API baseline | 300 / minute |
| Credentials | 10 / minute, keyed by IP **and** email |
| Completions | 40 / minute |
| Uploads | 30 / minute |

Signed-in traffic is keyed by user id, so one user behind a shared NAT cannot
exhaust everyone else's budget.

## Secrets

Provider keys are read from the environment, never sent to the browser, and
redacted from logs. `GET /api/models` reports only *whether* a provider is
configured. Environment variables are validated at startup, so a missing or
short `AUTH_SECRET` fails the boot rather than the first request.

## Error handling

Every error reaching a client passes through one handler that maps it to a
curated code and a message chosen for a human. Stack traces, SQL and vendor
prose are logged with a request id and never serialised. In development only,
and only for genuine 500s, the cause's name and message are echoed back.

## Known gaps

Honest about what is not here:

- **No email transport.** Password reset generates a real, single-use token and
  the correct link; outside production the link is returned in the response so
  the flow is testable. Wiring an email provider is the remaining step.
- **No 2FA and no OAuth.** The session layer is designed to accommodate both —
  sessions are already server-side records rather than self-contained tokens.
- **No account lockout.** Rate limiting slows credential stuffing but does not
  lock an account, which is itself a denial-of-service vector. Lockout wants a
  notification channel first.
- **Local disk storage.** Fine for a single host; the `StorageDriver` interface
  is the seam for object storage with per-object access control.
- **No audit log.** Structured logs record who did what, but there is no
  queryable, tamper-evident trail.
