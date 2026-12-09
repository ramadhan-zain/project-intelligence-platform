CREATE TABLE "document_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_links_document_entity_key" UNIQUE("document_id","entity_type","entity_id"),
	CONSTRAINT "document_links_entity_type_check" CHECK (entity_type in ('task', 'document', 'requirement', 'decision', 'pull_request', 'commit', 'release')),
	CONSTRAINT "document_links_self_check" CHECK (entity_type <> 'document' or entity_id <> document_id)
);
--> statement-breakpoint
ALTER TABLE "document_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"changed_fields" text[] NOT NULL,
	"snapshot" jsonb NOT NULL,
	"source_commit" text,
	"changed_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_versions_document_version_key" UNIQUE("document_id","version")
);
--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid,
	"integration_id" uuid,
	"source" text GENERATED ALWAYS AS (coalesce(integration_id::text, 'platform')) STORED NOT NULL,
	"external_id" text,
	"title" text NOT NULL,
	"type" text DEFAULT 'custom' NOT NULL,
	"format" text DEFAULT 'markdown' NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"origin" text DEFAULT 'platform' NOT NULL,
	"visibility" text DEFAULT 'organization' NOT NULL,
	"generator" text,
	"source_path" text,
	"source_branch" text,
	"source_commit" text,
	"source_reference" text,
	"source_url" text,
	"source_updated_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "documents_project_source_external_key" UNIQUE("project_id","source","external_id"),
	CONSTRAINT "documents_type_check" CHECK (type in ('overview', 'architecture', 'requirements', 'specification', 'agent_instructions', 'technical_decision', 'development_notes', 'deployment', 'testing', 'release_notes', 'custom')),
	CONSTRAINT "documents_format_check" CHECK (format in ('markdown', 'json', 'text')),
	CONSTRAINT "documents_origin_check" CHECK (origin in ('repository', 'external_service', 'platform', 'upload', 'generated', 'agent')),
	CONSTRAINT "documents_visibility_check" CHECK (visibility in ('organization', 'project', 'shared', 'private')),
	CONSTRAINT "documents_origin_source_check" CHECK (case origin
        when 'repository' then integration_id is not null and source_path is not null
        when 'external_service' then true
        else integration_id is null end),
	CONSTRAINT "documents_source_reference_check" CHECK (integration_id is null or (external_id is not null and source_reference is not null)),
	CONSTRAINT "documents_generator_check" CHECK ((origin = 'generated') = (generator is not null))
);
--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "technical_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid,
	"integration_id" uuid,
	"source" text GENERATED ALWAYS AS (coalesce(integration_id::text, 'platform')) STORED NOT NULL,
	"external_id" text,
	"document_id" uuid,
	"title" text NOT NULL,
	"context" text DEFAULT '' NOT NULL,
	"decision" text NOT NULL,
	"consequences" text DEFAULT '' NOT NULL,
	"origin" text DEFAULT 'platform' NOT NULL,
	"author_id" uuid DEFAULT app.current_user_id(),
	"author_name" text,
	"source_path" text,
	"source_commit" text,
	"source_reference" text,
	"source_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "technical_decisions_project_source_external_key" UNIQUE("project_id","source","external_id"),
	CONSTRAINT "technical_decisions_origin_check" CHECK (origin in ('repository', 'platform', 'agent')),
	CONSTRAINT "technical_decisions_origin_source_check" CHECK ((origin = 'repository') = (integration_id is not null)),
	CONSTRAINT "technical_decisions_source_reference_check" CHECK (integration_id is null or (external_id is not null and source_reference is not null)),
	CONSTRAINT "technical_decisions_author_check" CHECK (origin = 'repository' or author_id is not null)
);
--> statement-breakpoint
ALTER TABLE "technical_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_links" ADD CONSTRAINT "document_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_links" ADD CONSTRAINT "document_links_document_fk" FOREIGN KEY ("document_id","project_id","organization_id") REFERENCES "public"."documents"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_fk" FOREIGN KEY ("document_id","project_id","organization_id") REFERENCES "public"."documents"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_document_fk" FOREIGN KEY ("document_id","project_id","organization_id") REFERENCES "public"."documents"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_links_entity_idx" ON "document_links" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "documents_project_type_idx" ON "documents" USING btree ("project_id","type");--> statement-breakpoint
CREATE INDEX "technical_decisions_project_idx" ON "technical_decisions" USING btree ("project_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "document_links" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "document_versions" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "documents" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "technical_decisions" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand: document history is never rewritten (FR-11.4, T-035); default privileges granted all DML.
REVOKE UPDATE, DELETE ON "document_versions" FROM pip_app;
