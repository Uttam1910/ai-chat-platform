# Documents and retrieval

## Pipeline

```
Upload → sniff type → store blob → extract text → chunk → embed → retrieve → prompt
```

Steps one through four are awaited, so the upload response already says whether
the file is usable. Embedding is a round-trip to a third party, so it runs in
the background and retrieval falls back to full-text ranking until it lands.

| Format | Extraction |
| --- | --- |
| PDF | `pdf-parse`; an image-only PDF fails explicitly with "looks like a scanned PDF" |
| DOCX | `mammoth` |
| TXT / MD / CSV / JSON | Direct UTF-8 |
| PNG / JPEG / WebP / GIF | No extraction — passed inline to vision-capable models |

Failures are recorded, never swallowed: the attachment is marked `FAILED` with a
reason the UI shows, rather than quietly attaching an empty document.

## Chunking

Splits on paragraph boundaries toward ~3,200 characters with ~320 characters of
overlap. Paragraph boundaries keep a chunk a coherent passage; the overlap keeps
a sentence that straddles a boundary retrievable from either side. A single
oversized paragraph is hard-split rather than emitted whole.

## Retrieval without pgvector

pgvector is not guaranteed to be installed, so embeddings are stored as raw
little-endian `Float32` bytes in a `Bytes` column, written through a `DataView`
so the encoding is explicit and portable.

The candidate set is bounded by construction — only chunks from files attached
to *this* conversation — so exact cosine similarity in application code is both
accurate and fast at this scale. Matches below 0.2 are discarded: a weak match
spends context and invites the model to answer from an irrelevant passage.

**When no embedding provider is configured, retrieval degrades to Postgres
full-text ranking rather than switching off.** Document Q&A works without an
OpenAI key; it is simply lexical rather than semantic. This path is covered by
`tests/integration/files.test.ts`.

## Context assembly

Retrieved passages are appended to the system prompt, numbered and attributed,
with an instruction to cite the bracketed number and to say so rather than
inventing detail when the passages do not contain the answer.

They go **last**, after the stable base prompt and the user's instructions, so
the cacheable prefix stays byte-identical across turns.

Document bodies are never pasted wholesale. The message carries a marker
(`[Attached file: "runbook.pdf", 40 pages]`) and the relevant excerpts arrive
through retrieval — which is what stops a long PDF consuming the entire window.

## Context budgeting

Before each request, history is trimmed against a real budget:

```
budget = contextWindow − maxOutputTokens − systemPromptTokens − 1500 (safety margin)
```

Messages are kept newest-first until the budget is exhausted; the count dropped
is reported rather than silently discarded. Token counts here are character-based
estimates, used **only** for budgeting — never for reporting usage. Billed
numbers come from the provider or are recorded as unreported.

## Upgrading to pgvector

Worth doing once a corpus outgrows per-conversation retrieval:

1. `CREATE EXTENSION vector;`
2. Add `embedding vector(1536)` to `document_chunks` and backfill from the
   existing `Bytes` column.
3. Build an index: `USING hnsw (embedding vector_cosine_ops)`.
4. Replace the in-application similarity loop in
   `retrieval.service.ts → retrieveByEmbedding` with an `ORDER BY embedding <=> $1`
   query.

Nothing outside that one function changes: `retrievePassages` is the seam, and
the chunking, storage and prompt-assembly steps are unaffected.

## Not yet implemented

- Re-ranking after retrieval
- Cross-conversation / workspace-wide retrieval
- OCR for scanned PDFs
- Per-chunk citation links back to a page or offset in the UI
