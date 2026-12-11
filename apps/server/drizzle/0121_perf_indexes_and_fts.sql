ALTER TABLE "responses" ADD COLUMN IF NOT EXISTS "search_vector" tsvector;--> statement-breakpoint
ALTER TABLE "responses" ADD COLUMN IF NOT EXISTS "compaction_strategy" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN IF NOT EXISTS "has_messages" boolean;--> statement-breakpoint
UPDATE "responses"
SET "search_vector" = to_tsvector(
  'simple',
  left(coalesce("input", ''), 125000) || ' ' || left(coalesce("output", ''), 125000)
)
WHERE "search_vector" IS NULL AND "deleted_at" IS NULL;--> statement-breakpoint
UPDATE "responses"
SET "compaction_strategy" = CASE
  WHEN "output" LIKE '%"pulpo_compaction"%' AND "output" LIKE '%"completed"%' THEN
    CASE
      WHEN NOT "agent_mode" AND "output" LIKE '%"pre_response"%' AND "output" LIKE '%"user_messages"%' THEN 'user_messages'
      WHEN NOT "agent_mode" AND "output" LIKE '%"pre_response"%' THEN 'legacy'
      WHEN "output" LIKE '%"user_messages"%' THEN 'agent_user_messages'
      ELSE 'none'
    END
  ELSE 'none'
END
WHERE "compaction_strategy" IS NULL AND "status" IN ('completed', 'failed', 'cancelled', 'incomplete');--> statement-breakpoint
UPDATE "agent_runs"
SET "has_messages" = ("context" LIKE '%"messages":[%' AND "context" NOT LIKE '%"messages":[]%')
WHERE "has_messages" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_user_active_status_idx" ON "responses" USING btree ("user_id", "status") WHERE "responses"."status" in ('queued', 'in_progress') and "responses"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_chat_parent_active_idx" ON "responses" USING btree ("chat_id", "parent_response_id") WHERE "responses"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_parent_response_id_idx" ON "responses" USING btree ("parent_response_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_chat_created_id_active_idx" ON "responses" USING btree ("chat_id", "created_at", "id") WHERE "responses"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_search_vector_idx" ON "responses" USING gin ("search_vector") WHERE "responses"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_events_api_key_created_idx" ON "usage_events" USING btree ("api_key_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "budget_reservations_api_key_pending_idx" ON "budget_reservations" USING btree ("api_key_id", "status") WHERE "budget_reservations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_ledger_user_response_idx" ON "credit_ledger" USING btree ("user_id", "response_id") WHERE "credit_ledger"."response_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_chat_id_idx" ON "attachments" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_leases_response_id_idx" ON "workspace_leases" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_leases_chat_id_idx" ON "workspace_leases" USING btree ("chat_id");
