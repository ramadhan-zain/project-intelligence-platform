CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"actor_type" text NOT NULL,
	"actor_id" uuid DEFAULT app.current_user_id(),
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor_type_check" CHECK (actor_type in ('user', 'agent', 'system')),
	CONSTRAINT "audit_log_actor_check" CHECK (actor_type = 'system' or actor_id is not null)
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dead_letter_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"event_id" uuid,
	"queue" text NOT NULL,
	"job_name" text NOT NULL,
	"job_data" jsonb NOT NULL,
	"error" text NOT NULL,
	"attempts" integer NOT NULL,
	"replayed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dead_letter_events_event_project_check" CHECK (event_id is null or project_id is not null),
	CONSTRAINT "dead_letter_events_attempts_check" CHECK (attempts >= 1)
);
--> statement-breakpoint
ALTER TABLE "dead_letter_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "project_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid,
	"integration_id" uuid,
	"event_type" text NOT NULL,
	"schema_version" integer NOT NULL,
	"source_type" text NOT NULL,
	"source_name" text NOT NULL,
	"adapter_version" text,
	"entity_type" text NOT NULL,
	"entity_external_id" text NOT NULL,
	"external_event_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"sequence" bigint,
	"payload" jsonb,
	"payload_sha256" text NOT NULL,
	"enqueued_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_events_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "project_events_source_event_key" UNIQUE("integration_id","source_name","external_event_id"),
	CONSTRAINT "project_events_source_type_check" CHECK (source_type in ('repository_adapter', 'git_provider', 'agent', 'cli', 'manual', 'external_service', 'platform')),
	CONSTRAINT "project_events_integration_check" CHECK (integration_id is not null or source_type in ('manual', 'platform')),
	CONSTRAINT "project_events_schema_version_check" CHECK (schema_version >= 1),
	CONSTRAINT "project_events_external_event_id_check" CHECK (char_length(external_event_id) between 1 and 200),
	CONSTRAINT "project_events_payload_check" CHECK (jsonb_typeof(payload) = 'object'),
	CONSTRAINT "project_events_payload_sha256_check" CHECK (payload_sha256 ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "project_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sync_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"result" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_results_event_key" UNIQUE("event_id"),
	CONSTRAINT "sync_results_result_check" CHECK (result in ('applied', 'skipped', 'conflict', 'failed')),
	CONSTRAINT "sync_results_reason_check" CHECK (result = 'applied' or reason is not null)
);
--> statement-breakpoint
ALTER TABLE "sync_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_events" ADD CONSTRAINT "dead_letter_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_events" ADD CONSTRAINT "dead_letter_events_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_events" ADD CONSTRAINT "dead_letter_events_event_fk" FOREIGN KEY ("event_id","project_id","organization_id") REFERENCES "public"."project_events"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_results" ADD CONSTRAINT "sync_results_event_fk" FOREIGN KEY ("event_id","project_id","organization_id") REFERENCES "public"."project_events"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_organization_idx" ON "audit_log" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "dead_letter_events_organization_idx" ON "dead_letter_events" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "project_events_project_occurred_idx" ON "project_events" USING btree ("project_id","occurred_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dead_letter_events" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "project_events" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sync_results" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand: the audit log is append-only for the app role (FR-10.5); default privileges granted all DML.
REVOKE UPDATE, DELETE ON "audit_log" FROM pip_app;
