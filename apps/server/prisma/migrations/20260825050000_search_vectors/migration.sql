-- Full-text + trigram search infrastructure.
--
-- Prisma cannot express generated tsvector columns, so they are declared here.
-- `to_tsvector(regconfig, text)` is IMMUTABLE when the config is passed
-- explicitly, which is what makes the STORED generated column legal.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Conversation titles ------------------------------------------------------
ALTER TABLE "conversations"
  ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("title", ''))) STORED;

CREATE INDEX "conversations_search_vector_idx"
  ON "conversations" USING GIN ("search_vector");

-- Fuzzy / substring matching on titles ("proj" -> "Project kickoff").
CREATE INDEX "conversations_title_trgm_idx"
  ON "conversations" USING GIN ("title" gin_trgm_ops);

-- Message content ----------------------------------------------------------
ALTER TABLE "message_parts"
  ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("text", ''))) STORED;

CREATE INDEX "message_parts_search_vector_idx"
  ON "message_parts" USING GIN ("search_vector");

-- Retrieval fallback when no embedding provider is configured ---------------
ALTER TABLE "document_chunks"
  ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("content", ''))) STORED;

CREATE INDEX "document_chunks_search_vector_idx"
  ON "document_chunks" USING GIN ("search_vector");

-- Only ACTIVE, non-deleted conversations are listed in the sidebar; a partial
-- index keeps that hot path small.
CREATE INDEX "conversations_active_recent_idx"
  ON "conversations" ("user_id", "last_message_at" DESC)
  WHERE "deleted_at" IS NULL AND "status" = 'ACTIVE';
