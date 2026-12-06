CREATE TABLE "billing_handoff_codes" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"source_session_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_handoff_codes" ADD CONSTRAINT "billing_handoff_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_handoff_codes" ADD CONSTRAINT "billing_handoff_codes_source_session_id_sessions_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_handoff_codes_expiry_idx" ON "billing_handoff_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "billing_handoff_codes_session_idx" ON "billing_handoff_codes" USING btree ("source_session_id");--> statement-breakpoint
CREATE INDEX "billing_handoff_codes_user_idx" ON "billing_handoff_codes" USING btree ("user_id");