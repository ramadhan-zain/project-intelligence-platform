-- Context cache (T-061, FR-7.8, NFR-4, OQ-147): cached context answers, and each project's version of every kind
-- of record they read, bumped by statement triggers in the same transaction as the change.
CREATE TABLE "context_cache" (
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"input_hash" text NOT NULL,
	"standing_hash" text NOT NULL,
	"input_versions" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_cache_key" UNIQUE("project_id","operation","input_hash","standing_hash"),
	CONSTRAINT "context_cache_input_hash_check" CHECK (input_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "context_cache_standing_hash_check" CHECK (standing_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "context_cache" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "context_versions" (
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_versions_project_kind_key" UNIQUE("project_id","kind"),
	CONSTRAINT "context_versions_kind_check" CHECK (kind in ('project', 'tasks', 'documents', 'decisions', 'requirements', 'git', 'activity'))
);
--> statement-breakpoint
ALTER TABLE "context_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_cache" ADD CONSTRAINT "context_cache_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_cache" ADD CONSTRAINT "context_cache_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "context_cache_project_created_idx" ON "context_cache" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "context_cache" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "context_versions" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());
--> statement-breakpoint
-- Added by hand (T-061): one statement trigger per event and table bumps the version of the table's kind for each
-- project the statement touched. It runs as the caller, so the tenant policy of context_versions applies.
CREATE FUNCTION app.bump_context_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO context_versions AS v (organization_id, project_id, kind)
      SELECT DISTINCT organization_id, project_id, TG_ARGV[0] FROM new_rows WHERE project_id IS NOT NULL
      ON CONFLICT (project_id, kind) DO UPDATE SET version = v.version + 1, updated_at = now();
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO context_versions AS v (organization_id, project_id, kind)
      SELECT organization_id, project_id, TG_ARGV[0] FROM new_rows WHERE project_id IS NOT NULL
      UNION SELECT organization_id, project_id, TG_ARGV[0] FROM old_rows WHERE project_id IS NOT NULL
      ON CONFLICT (project_id, kind) DO UPDATE SET version = v.version + 1, updated_at = now();
  ELSE
    INSERT INTO context_versions AS v (organization_id, project_id, kind)
      SELECT DISTINCT organization_id, project_id, TG_ARGV[0] FROM old_rows WHERE project_id IS NOT NULL
      ON CONFLICT (project_id, kind) DO UPDATE SET version = v.version + 1, updated_at = now();
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- The project row itself: its id is the project.
CREATE FUNCTION app.bump_project_context_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO context_versions AS v (organization_id, project_id, kind)
    SELECT organization_id, id, 'project' FROM new_rows
    ON CONFLICT (project_id, kind) DO UPDATE SET version = v.version + 1, updated_at = now();
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER projects_context_upd AFTER UPDATE ON "projects" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_project_context_version();
--> statement-breakpoint
CREATE TRIGGER repositories_context_ins AFTER INSERT ON "repositories" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER repositories_context_upd AFTER UPDATE ON "repositories" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER repositories_context_del AFTER DELETE ON "repositories" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');
--> statement-breakpoint
CREATE TRIGGER repository_integrations_context_ins AFTER INSERT ON "repository_integrations" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER repository_integrations_context_upd AFTER UPDATE ON "repository_integrations" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER repository_integrations_context_del AFTER DELETE ON "repository_integrations" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');
--> statement-breakpoint
CREATE TRIGGER milestones_context_ins AFTER INSERT ON "milestones" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER milestones_context_upd AFTER UPDATE ON "milestones" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER milestones_context_del AFTER DELETE ON "milestones" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');
--> statement-breakpoint
CREATE TRIGGER project_members_context_ins AFTER INSERT ON "project_members" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER project_members_context_upd AFTER UPDATE ON "project_members" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER project_members_context_del AFTER DELETE ON "project_members" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');
--> statement-breakpoint
CREATE TRIGGER project_shares_context_ins AFTER INSERT ON "project_shares" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER project_shares_context_upd AFTER UPDATE ON "project_shares" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');--> statement-breakpoint
CREATE TRIGGER project_shares_context_del AFTER DELETE ON "project_shares" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('project');
--> statement-breakpoint
CREATE TRIGGER tasks_context_ins AFTER INSERT ON "tasks" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER tasks_context_upd AFTER UPDATE ON "tasks" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER tasks_context_del AFTER DELETE ON "tasks" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');
--> statement-breakpoint
CREATE TRIGGER task_dependencies_context_ins AFTER INSERT ON "task_dependencies" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER task_dependencies_context_upd AFTER UPDATE ON "task_dependencies" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER task_dependencies_context_del AFTER DELETE ON "task_dependencies" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');
--> statement-breakpoint
CREATE TRIGGER task_comments_context_ins AFTER INSERT ON "task_comments" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER task_comments_context_upd AFTER UPDATE ON "task_comments" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');--> statement-breakpoint
CREATE TRIGGER task_comments_context_del AFTER DELETE ON "task_comments" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('tasks');
--> statement-breakpoint
CREATE TRIGGER commits_context_ins AFTER INSERT ON "commits" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER commits_context_upd AFTER UPDATE ON "commits" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER commits_context_del AFTER DELETE ON "commits" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER branches_context_ins AFTER INSERT ON "branches" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER branches_context_upd AFTER UPDATE ON "branches" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER branches_context_del AFTER DELETE ON "branches" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER pull_requests_context_ins AFTER INSERT ON "pull_requests" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER pull_requests_context_upd AFTER UPDATE ON "pull_requests" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER pull_requests_context_del AFTER DELETE ON "pull_requests" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER pull_request_status_history_context_ins AFTER INSERT ON "pull_request_status_history" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER pull_request_status_history_context_upd AFTER UPDATE ON "pull_request_status_history" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER pull_request_status_history_context_del AFTER DELETE ON "pull_request_status_history" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER releases_context_ins AFTER INSERT ON "releases" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER releases_context_upd AFTER UPDATE ON "releases" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER releases_context_del AFTER DELETE ON "releases" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER release_commits_context_ins AFTER INSERT ON "release_commits" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER release_commits_context_upd AFTER UPDATE ON "release_commits" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER release_commits_context_del AFTER DELETE ON "release_commits" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER task_commits_context_ins AFTER INSERT ON "task_commits" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_commits_context_upd AFTER UPDATE ON "task_commits" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_commits_context_del AFTER DELETE ON "task_commits" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER task_branches_context_ins AFTER INSERT ON "task_branches" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_branches_context_upd AFTER UPDATE ON "task_branches" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_branches_context_del AFTER DELETE ON "task_branches" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER task_pull_requests_context_ins AFTER INSERT ON "task_pull_requests" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_pull_requests_context_upd AFTER UPDATE ON "task_pull_requests" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');--> statement-breakpoint
CREATE TRIGGER task_pull_requests_context_del AFTER DELETE ON "task_pull_requests" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('git');
--> statement-breakpoint
CREATE TRIGGER documents_context_ins AFTER INSERT ON "documents" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER documents_context_upd AFTER UPDATE ON "documents" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER documents_context_del AFTER DELETE ON "documents" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');
--> statement-breakpoint
CREATE TRIGGER document_versions_context_ins AFTER INSERT ON "document_versions" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER document_versions_context_upd AFTER UPDATE ON "document_versions" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER document_versions_context_del AFTER DELETE ON "document_versions" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');
--> statement-breakpoint
CREATE TRIGGER document_links_context_ins AFTER INSERT ON "document_links" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER document_links_context_upd AFTER UPDATE ON "document_links" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');--> statement-breakpoint
CREATE TRIGGER document_links_context_del AFTER DELETE ON "document_links" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('documents');
--> statement-breakpoint
CREATE TRIGGER technical_decisions_context_ins AFTER INSERT ON "technical_decisions" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');--> statement-breakpoint
CREATE TRIGGER technical_decisions_context_upd AFTER UPDATE ON "technical_decisions" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');--> statement-breakpoint
CREATE TRIGGER technical_decisions_context_del AFTER DELETE ON "technical_decisions" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');
--> statement-breakpoint
CREATE TRIGGER decision_changes_context_ins AFTER INSERT ON "decision_changes" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');--> statement-breakpoint
CREATE TRIGGER decision_changes_context_upd AFTER UPDATE ON "decision_changes" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');--> statement-breakpoint
CREATE TRIGGER decision_changes_context_del AFTER DELETE ON "decision_changes" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('decisions');
--> statement-breakpoint
CREATE TRIGGER requirements_context_ins AFTER INSERT ON "requirements" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirements_context_upd AFTER UPDATE ON "requirements" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirements_context_del AFTER DELETE ON "requirements" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER requirement_versions_context_ins AFTER INSERT ON "requirement_versions" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirement_versions_context_upd AFTER UPDATE ON "requirement_versions" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirement_versions_context_del AFTER DELETE ON "requirement_versions" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER approvals_context_ins AFTER INSERT ON "approvals" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER approvals_context_upd AFTER UPDATE ON "approvals" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER approvals_context_del AFTER DELETE ON "approvals" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER change_requests_context_ins AFTER INSERT ON "change_requests" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER change_requests_context_upd AFTER UPDATE ON "change_requests" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER change_requests_context_del AFTER DELETE ON "change_requests" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER qa_results_context_ins AFTER INSERT ON "qa_results" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER qa_results_context_upd AFTER UPDATE ON "qa_results" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER qa_results_context_del AFTER DELETE ON "qa_results" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER design_references_context_ins AFTER INSERT ON "design_references" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER design_references_context_upd AFTER UPDATE ON "design_references" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER design_references_context_del AFTER DELETE ON "design_references" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
--> statement-breakpoint
CREATE TRIGGER project_events_context_ins AFTER INSERT ON "project_events" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER project_events_context_upd AFTER UPDATE ON "project_events" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER project_events_context_del AFTER DELETE ON "project_events" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');
--> statement-breakpoint
CREATE TRIGGER sync_results_context_ins AFTER INSERT ON "sync_results" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER sync_results_context_upd AFTER UPDATE ON "sync_results" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER sync_results_context_del AFTER DELETE ON "sync_results" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');
--> statement-breakpoint
CREATE TRIGGER sync_conflicts_context_ins AFTER INSERT ON "sync_conflicts" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER sync_conflicts_context_upd AFTER UPDATE ON "sync_conflicts" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');--> statement-breakpoint
CREATE TRIGGER sync_conflicts_context_del AFTER DELETE ON "sync_conflicts" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('activity');
