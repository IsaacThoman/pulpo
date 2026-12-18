-- Office documents: a live document's kind on its node (null is Markdown), binary parts of
-- documents kept outside their Yjs state, cached renditions, and kept original uploads. Additive
-- and idempotent, so it can be applied again after a renumbering.
CREATE TABLE IF NOT EXISTS "file_doc_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"node_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"object_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"width" integer,
	"height" integer,
	"status" text DEFAULT 'ready' NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unreferenced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_doc_assets_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "file_doc_assets_size_check" CHECK ("file_doc_assets"."size_bytes" >= 0),
	CONSTRAINT "file_doc_assets_status_check" CHECK ("file_doc_assets"."status" in ('pending', 'ready')),
	CONSTRAINT "file_doc_assets_sha256_check" CHECK ("file_doc_assets"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "file_renditions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"node_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_checksum" text NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"object_key" text,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"error" text,
	"truncated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_renditions_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "file_renditions_format_check" CHECK ("file_renditions"."format" in ('pdf', 'docx', 'xlsx', 'pptx', 'png')),
	CONSTRAINT "file_renditions_status_check" CHECK ("file_renditions"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "file_renditions_ready_check" CHECK ("file_renditions"."status" <> 'ready' or "file_renditions"."object_key" is not null)
);
--> statement-breakpoint
ALTER TABLE "file_nodes" ADD COLUMN IF NOT EXISTS "doc_kind" text;--> statement-breakpoint
ALTER TABLE "file_versions" ADD COLUMN IF NOT EXISTS "reason" text;--> statement-breakpoint
ALTER TABLE "file_versions" ADD COLUMN IF NOT EXISTS "name" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "file_doc_assets" ADD CONSTRAINT "file_doc_assets_node_id_file_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."file_nodes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "file_doc_assets" ADD CONSTRAINT "file_doc_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "file_renditions" ADD CONSTRAINT "file_renditions_node_id_file_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."file_nodes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "file_renditions" ADD CONSTRAINT "file_renditions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_doc_assets_node_sha256_unique" ON "file_doc_assets" USING btree ("node_id","sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_doc_assets_user_idx" ON "file_doc_assets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_doc_assets_checked_idx" ON "file_doc_assets" USING btree ("checked_at") WHERE "file_doc_assets"."status" = 'ready';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_renditions_source_format_unique" ON "file_renditions" USING btree ("node_id","source_checksum","format");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_renditions_user_idx" ON "file_renditions" USING btree ("user_id");--> statement-breakpoint
-- Rollout safety: a binary from before Office documents that renames or repairs one flips its
-- kind to 'blob', which violates this check, so its transaction rolls back.
DO $$ BEGIN
	ALTER TABLE "file_nodes" ADD CONSTRAINT "file_nodes_doc_kind_check" CHECK ("file_nodes"."doc_kind" is null or ("file_nodes"."kind" = 'doc' and "file_nodes"."doc_kind" in ('document', 'spreadsheet', 'presentation')));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_reason_check" CHECK ("file_versions"."reason" is null or "file_versions"."reason" = 'original');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
