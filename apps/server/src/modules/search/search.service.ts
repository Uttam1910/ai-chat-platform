import { prisma } from '../../lib/prisma.js';

/**
 * Server-side conversation search.
 *
 * Runs entirely in Postgres against the GIN-indexed tsvector columns. The
 * browser never receives a corpus to filter locally — that would be both a
 * privacy problem and unusable past a few hundred conversations.
 *
 * Two passes are combined:
 *   - title matches, which use full-text ranking *and* trigram similarity so a
 *     partial word ("proj") still finds "Project kickoff";
 *   - message-body matches, with a `ts_headline` snippet so the result shows
 *     why it matched.
 */

export interface SearchHit {
  conversationId: string;
  title: string;
  pinned: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  lastMessageAt: string | null;
  matchType: 'title' | 'message';
  messageId: string | null;
  snippet: string | null;
  score: number;
}

interface TitleRow {
  id: string;
  title: string;
  pinned: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  last_message_at: Date | null;
  score: number;
}

interface MessageRow extends TitleRow {
  message_id: string;
  snippet: string;
}

export async function searchConversations(
  userId: string,
  rawQuery: string,
  limit = 20,
): Promise<SearchHit[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];

  const perSide = Math.max(5, Math.ceil(limit / 2) + 5);
  const likePattern = `%${query.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;

  const [titleRows, messageRows] = await Promise.all([
    prisma.$queryRaw<TitleRow[]>`
      SELECT c.id, c.title, c.pinned, c.status::text AS status, c.last_message_at,
             GREATEST(
               ts_rank(c.search_vector, websearch_to_tsquery('english', ${query})),
               similarity(c.title, ${query})
             )::float8 AS score
      FROM conversations c
      WHERE c.user_id = ${userId}::uuid
        AND c.deleted_at IS NULL
        AND (
          c.search_vector @@ websearch_to_tsquery('english', ${query})
          OR c.title ILIKE ${likePattern}
        )
      ORDER BY score DESC, c.last_message_at DESC NULLS LAST
      LIMIT ${perSide}
    `,
    prisma.$queryRaw<MessageRow[]>`
      SELECT DISTINCT ON (c.id)
             c.id, c.title, c.pinned, c.status::text AS status, c.last_message_at,
             m.id AS message_id,
             ts_rank(mp.search_vector, websearch_to_tsquery('english', ${query}))::float8 AS score,
             ts_headline(
               'english', mp.text, websearch_to_tsquery('english', ${query}),
               'StartSel=<mark>, StopSel=</mark>, MaxFragments=1, MaxWords=24, MinWords=8'
             ) AS snippet
      FROM message_parts mp
      JOIN messages m ON m.id = mp.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.user_id = ${userId}::uuid
        AND c.deleted_at IS NULL
        AND mp.search_vector @@ websearch_to_tsquery('english', ${query})
      ORDER BY c.id, score DESC
      LIMIT ${perSide}
    `,
  ]);

  const hits: SearchHit[] = [
    ...titleRows.map((row) => ({
      conversationId: row.id,
      title: row.title,
      pinned: row.pinned,
      status: row.status,
      lastMessageAt: row.last_message_at?.toISOString() ?? null,
      matchType: 'title' as const,
      messageId: null,
      snippet: null,
      // Title matches are what a user usually means; nudge them above body hits.
      score: row.score + 0.5,
    })),
    ...messageRows.map((row) => ({
      conversationId: row.id,
      title: row.title,
      pinned: row.pinned,
      status: row.status,
      lastMessageAt: row.last_message_at?.toISOString() ?? null,
      matchType: 'message' as const,
      messageId: row.message_id,
      snippet: row.snippet,
      score: row.score,
    })),
  ];

  // One row per conversation: prefer the title hit, else the best snippet.
  const best = new Map<string, SearchHit>();
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (!best.has(hit.conversationId)) best.set(hit.conversationId, hit);
  }

  return [...best.values()].slice(0, limit);
}
