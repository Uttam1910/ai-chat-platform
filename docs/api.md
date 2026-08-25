# API

Base path `/api`. All responses share one envelope, so a client can branch on
the presence of `error` alone.

```jsonc
// success
{ "data": <payload>, "meta": { /* pagination, flags */ } }

// failure
{ "error": { "code": "...", "message": "...", "details": [...], "requestId": "..." } }
```

`message` is always a sentence chosen for a user to read. Stack traces, SQL and
provider payloads never cross the boundary — they go to the log, keyed by
`requestId`, which is also returned in the `X-Request-Id` header.

## Conventions

- **Auth** — an `atlas_session` HttpOnly cookie. Protected routes answer `401`
  when it is absent or stale.
- **CSRF** — every non-`GET`/`HEAD`/`OPTIONS` request must send
  `X-CSRF-Token` matching the readable `atlas_csrf` cookie.
- **Ownership** — a resource belonging to another user answers `404`, not `403`.
  A `403` would confirm the id exists. Reads of a resource *by id* answer `404`
  to an anonymous caller too, for the same reason.
- **Principals** — chat, conversation and message routes accept either an
  account holder or a guest. Everything else remains account-only. Ownership is
  always derived from the server-side session, never from the request body.
- **Pagination** — cursor-based; `meta.pageInfo = { hasMore, nextCursor }`.

## Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION_ERROR` | 422 | Field errors in `details` |
| `BAD_REQUEST` | 400 | Malformed or semantically invalid |
| `UNAUTHORIZED` | 401 | Not signed in |
| `FORBIDDEN` | 403 | Signed in, not permitted (includes CSRF failures) |
| `NOT_FOUND` | 404 | Missing, or not yours |
| `CONFLICT` | 409 | Already exists, or already running |
| `PAYLOAD_TOO_LARGE` | 413 | Above the upload or body limit |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | File type not on the allow-list |
| `RATE_LIMITED` | 429 | Slow down |
| `MODEL_UNAVAILABLE` | 400 | Unknown, disabled, or unconfigured model |
| `GUEST_LIMIT_REACHED` | 403 | Free guest allowance spent, or a capability that needs an account |
| `GUEST_SESSION_EXPIRED` | 401 | The guest session is no longer usable |
| `GUEST_MODE_DISABLED` | 403 | Anonymous access is switched off |
| `CONTEXT_TOO_LARGE` | 413 | Conversation exceeds the model's window |
| `PROVIDER_RATE_LIMITED` | 429 | Vendor throttled us — retryable |
| `PROVIDER_TIMEOUT` | 504 | Vendor too slow — retryable |
| `PROVIDER_ERROR` | 502 | Vendor failed |
| `PROVIDER_UNAVAILABLE` | 503 | No credentials for that vendor |
| `INTERNAL_ERROR` | 500 | Unexpected — details are logged, not returned |

---

## Health

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/health` | Liveness. No dependencies touched. |
| `GET` | `/health/ready` | Readiness. Proves the database answers; reports configured providers and active runs. |

## Authentication

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| `POST` | `/auth/register` | `{ email, password, name }` | Password ≥ 12 chars. Signs in on success. |
| `POST` | `/auth/login` | `{ email, password }` | Identical response for a wrong password and an unknown address. |
| `POST` | `/auth/logout` | — | Revokes the current session. |
| `GET` | `/auth/me` | — | The signed-in user. |
| `PATCH` | `/auth/me` | `{ name?, avatarColor? }` | |
| `POST` | `/auth/password/change` | `{ currentPassword, newPassword }` | Revokes every other session, re-issues this one. |
| `POST` | `/auth/password/forgot` | `{ email }` | Always succeeds. Returns the link only outside production. |
| `POST` | `/auth/password/reset` | `{ token, password }` | Single-use token, 1 hour. |
| `GET` | `/auth/sessions` | — | Active sessions for the account screen. |
| `POST` | `/auth/sessions/revoke-all` | — | Signs out everywhere. |

Credential endpoints are rate limited by IP **and** submitted email, so an
attacker cannot rotate IPs to brute-force one account, nor lock out an account
by hammering it from elsewhere.

## Conversations

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/conversations` | `?filter=all\|pinned\|archived&cursor&limit` |
| `POST` | `/conversations` | `{ title?, modelId?, projectId?, systemPrompt? }` |
| `GET` | `/conversations/:id` | |
| `PATCH` | `/conversations/:id` | `{ title?, pinned?, archived?, modelId?, systemPrompt?, projectId? }` |
| `DELETE` | `/conversations/:id` | Soft delete — excluded from every query, recoverable |
| `POST` | `/conversations/:id/clear` | Removes messages, keeps the conversation |
| `POST` | `/conversations/:id/duplicate` | Copies the full history in one transaction |
| `GET` | `/conversations/:id/export` | `?format=markdown\|json` |
| `GET` | `/conversations/:id/messages` | `?limit&before` — newest-first paging, returned ascending |

## Messages

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/messages/:id` | Used to reconcile after a stream ends |
| `DELETE` | `/messages/:id` | Discards a failed turn |

## Chat

All four streaming endpoints return `text/event-stream`. Anything that can fail
synchronously — validation, model resolution, ownership — fails **before** the
stream opens, as an ordinary JSON error.

| Method | Path | Body |
| --- | --- | --- |
| `POST` | `/chat/stream` | `{ conversationId?, message, modelId?, attachmentIds? }` |
| `POST` | `/chat/regenerate` | `{ messageId, modelId? }` — replaces in place |
| `POST` | `/chat/continue` | `{ messageId }` — appends a continuation turn |
| `POST` | `/chat/edit` | `{ messageId, message, modelId? }` — edits and re-answers, discarding later turns |
| `GET` | `/chat/runs/:runId/stream` | Re-attach to a live run, replaying its buffer |
| `POST` | `/chat/runs/:runId/cancel` | Stop generating; commits the partial answer |

See [streaming.md](streaming.md) for the event sequence.

## Guest

Open to anonymous callers by design. Every route acts on the caller's *own*
session, derived from the cookie — never from the request body.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/guest/status` | Allowance, model and expiry. Does **not** create a session, so a crawler leaves no row behind. |
| `POST` | `/guest/migrate` | Claims the held session for the signed-in account. Requires `{ confirm: true }`. Idempotent. |
| `POST` | `/guest/end` | Ends the session and drops the cookie. |

A guest session is minted on the first message to `/chat/stream`, after the body
validates. See [guest-mode.md](guest-mode.md).

`POST /auth/register` returns `migration` (automatic); `POST /auth/login`
returns `pendingGuestMigration` (offered, never assumed).

## Models

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/models` | Every model with `available` and, when false, `unavailableReason`. Unavailable models are shown rather than hidden, so the UI can explain. A guest sees only the one model they will be served (`meta.guestRestricted`). |

## Files

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/files/capabilities` | Limits and accepted types, so the client does not hard-code them |
| `GET` | `/files` | `?conversationId` |
| `POST` | `/files` | `multipart/form-data`, field `files` |
| `GET` | `/files/:id/content` | Always `Content-Disposition: attachment` under a `default-src 'none'` CSP |
| `DELETE` | `/files/:id` | Cascades to document chunks |

## Search

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/search` | `?q&limit`. Titles and message bodies, entirely in Postgres. Minimum two characters. |

## Settings, usage, projects

| Method | Path | Notes |
| --- | --- | --- |
| `GET` / `PATCH` | `/settings` | Theme, default model, custom instructions, composer preferences |
| `GET` | `/usage` | `?days` — totals, per-model breakdown, daily series |
| `GET` / `POST` | `/projects` | |
| `PATCH` / `DELETE` | `/projects/:id` | Deleting a project keeps its conversations |
