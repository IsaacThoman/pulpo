CREATE TABLE "billing_usage_reset_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"target" text NOT NULL,
	"plans" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"target_user_id" uuid,
	"quantity_per_user" integer DEFAULT 1 NOT NULL,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"note" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_usage_reset_grants_target_check" CHECK ("billing_usage_reset_grants"."target" in ('user', 'plans')),
	CONSTRAINT "billing_usage_reset_grants_quantity_check" CHECK ("billing_usage_reset_grants"."quantity_per_user" >= 1),
	CONSTRAINT "billing_usage_reset_grants_recipient_count_check" CHECK ("billing_usage_reset_grants"."recipient_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "billing_usage_resets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_weekly_period_start" timestamp with time zone,
	"cleared_spent_micros" bigint,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_by" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_usage_resets_cleared_check" CHECK ("billing_usage_resets"."cleared_spent_micros" is null or "billing_usage_resets"."cleared_spent_micros" >= 0),
	CONSTRAINT "billing_usage_resets_terminal_check" CHECK (not ("billing_usage_resets"."used_at" is not null and "billing_usage_resets"."revoked_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "billing_usage_reset_grants" ADD CONSTRAINT "billing_usage_reset_grants_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_reset_grants" ADD CONSTRAINT "billing_usage_reset_grants_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_resets" ADD CONSTRAINT "billing_usage_resets_grant_id_billing_usage_reset_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."billing_usage_reset_grants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_resets" ADD CONSTRAINT "billing_usage_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_resets" ADD CONSTRAINT "billing_usage_resets_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_resets" ADD CONSTRAINT "billing_usage_resets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_usage_reset_grants_created_idx" ON "billing_usage_reset_grants" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "billing_usage_resets_user_active_idx" ON "billing_usage_resets" USING btree ("user_id","expires_at") WHERE "billing_usage_resets"."used_at" is null and "billing_usage_resets"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "billing_usage_resets_grant_idx" ON "billing_usage_resets" USING btree ("grant_id");
