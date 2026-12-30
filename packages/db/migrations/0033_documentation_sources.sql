CREATE TABLE "documentation_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"configuration" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token_key_id" text NOT NULL,
	"token_ciphertext" "bytea" NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentation_sources_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "documentation_sources_provider_check" CHECK (provider in ('notion')),
	CONSTRAINT "documentation_sources_status_check" CHECK (status in ('pending', 'active', 'error', 'removed')),
	CONSTRAINT "documentation_sources_token_key_id_check" CHECK (token_key_id ~ '^[0-9a-f]{16}$')
);
--> statement-breakpoint
ALTER TABLE "documentation_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documentation_sources" ADD CONSTRAINT "documentation_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentation_sources" ADD CONSTRAINT "documentation_sources_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentation_sources_project_idx" ON "documentation_sources" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "documentation_sources_token_key_idx" ON "documentation_sources" USING btree ("token_key_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "documentation_sources" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());