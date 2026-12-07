ALTER TABLE "queued_messages" ADD COLUMN IF NOT EXISTS "phone" jsonb;--> statement-breakpoint
ALTER TABLE "responses" ADD COLUMN IF NOT EXISTS "phone" jsonb;
