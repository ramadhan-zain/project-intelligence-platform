-- Linear and Jira credentials of a project (T-124, FR-13.1; OQ-188): one row per provider, the token encrypted.
CREATE TABLE "task_trackers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"site" text,
	"email" text,
	"token_key_id" text NOT NULL,
	"token_ciphertext" "bytea" NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_trackers_project_provider_key" UNIQUE("project_id","provider"),
	CONSTRAINT "task_trackers_provider_check" CHECK (provider in ('linear', 'jira')),
	CONSTRAINT "task_trackers_jira_site_check" CHECK ((provider = 'jira') = (site is not null and email is not null)),
	CONSTRAINT "task_trackers_token_key_id_check" CHECK (token_key_id ~ '^[0-9a-f]{16}$')
);
--> statement-breakpoint
ALTER TABLE "task_trackers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task_trackers" ADD CONSTRAINT "task_trackers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_trackers" ADD CONSTRAINT "task_trackers_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_trackers_token_key_idx" ON "task_trackers" USING btree ("token_key_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "task_trackers" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());
