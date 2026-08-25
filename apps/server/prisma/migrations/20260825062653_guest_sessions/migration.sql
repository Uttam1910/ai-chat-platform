-- CreateEnum
CREATE TYPE "UserKind" AS ENUM ('REGISTERED', 'GUEST');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "kind" "UserKind" NOT NULL DEFAULT 'REGISTERED',
ALTER COLUMN "email" DROP NOT NULL,
ALTER COLUMN "password_hash" DROP NOT NULL;

-- CreateTable
CREATE TABLE "guest_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "token_hash" TEXT NOT NULL,
    "user_id" UUID,
    "message_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "migrated_at" TIMESTAMP(3),
    "migrated_to_user_id" UUID,
    "user_agent" TEXT,
    "ip_address" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guest_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guest_sessions_token_hash_key" ON "guest_sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "guest_sessions_user_id_key" ON "guest_sessions"("user_id");

-- CreateIndex
CREATE INDEX "guest_sessions_expires_at_idx" ON "guest_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "guest_sessions_migrated_at_idx" ON "guest_sessions"("migrated_at");

-- CreateIndex
CREATE INDEX "users_kind_idx" ON "users"("kind");

-- AddForeignKey
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Credentials are now nullable, so the invariant that used to be enforced by
-- NOT NULL is restated as a CHECK. Postgres enforces it regardless of which
-- code path writes the row.
--
-- The second constraint is the security-relevant one: it makes it structurally
-- impossible for a guest row to ever acquire a password and become
-- sign-in-able, even through a bug or a manual UPDATE.
ALTER TABLE "users"
  ADD CONSTRAINT "users_registered_require_credentials"
  CHECK ("kind" <> 'REGISTERED' OR ("email" IS NOT NULL AND "password_hash" IS NOT NULL));

ALTER TABLE "users"
  ADD CONSTRAINT "users_guests_have_no_credentials"
  CHECK ("kind" <> 'GUEST' OR ("email" IS NULL AND "password_hash" IS NULL));
