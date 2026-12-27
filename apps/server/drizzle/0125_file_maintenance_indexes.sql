CREATE INDEX IF NOT EXISTS "file_nodes_pending_created_idx" ON "file_nodes" USING btree ("created_at") WHERE "file_nodes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_nodes_misnamed_doc_idx" ON "file_nodes" USING btree ("id") WHERE "file_nodes"."kind" = 'doc' AND "file_nodes"."name" !~* '\.(md|markdown)$';
