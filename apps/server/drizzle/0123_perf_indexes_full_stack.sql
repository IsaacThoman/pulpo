CREATE INDEX IF NOT EXISTS "api_keys_user_idx" ON "api_keys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "queued_messages_user_idx" ON "queued_messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chats_user_live_updated_idx" ON "chats" USING btree ("user_id", "updated_at" DESC) WHERE "chats"."deleted_at" is null and not "chats"."temporary";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chats_user_files_root_idx" ON "chats" USING btree ("user_id") WHERE "chats"."in_files_root" and "chats"."deleted_at" is null and not "chats"."temporary";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chats_user_folder_live_idx" ON "chats" USING btree ("user_id", "folder_id") WHERE "chats"."deleted_at" is null and not "chats"."temporary";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_runs_workspace_lease_idx" ON "agent_runs" USING btree ("workspace_lease_id") WHERE "agent_runs"."workspace_lease_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ocr_attempts_log_idx" ON "ocr_attempts" USING btree ("request_log_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_shares_chat_idx" ON "chat_shares" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_shares_user_idx" ON "chat_shares" USING btree ("user_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_docs_pending_edited_idx" ON "file_docs" USING btree ("last_edited_at") WHERE "file_docs"."pending_updates" > 0;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "responses_chat_lineage_active_idx" ON "responses" USING btree ("chat_id", "user_id", "parent_response_id", "id") WHERE "responses"."deleted_at" is null;
