CREATE TABLE "sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"result" text NOT NULL,
	"commit_sha" text,
	"adapter_version" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"diagnostics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"task_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_runs_kind_check" CHECK (kind in ('initial', 'full')),
	CONSTRAINT "sync_runs_result_check" CHECK (result in ('succeeded', 'failed')),
	CONSTRAINT "sync_runs_error_check" CHECK ((result = 'failed') = (error is not null)),
	CONSTRAINT "sync_runs_finished_check" CHECK (finished_at >= started_at)
);
--> statement-breakpoint
ALTER TABLE "sync_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "source_removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "technical_decisions" ADD COLUMN "source_removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_runs_integration_idx" ON "sync_runs" USING btree ("integration_id","finished_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sync_runs" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand (T-054): `/api/repositories/:repositoryId/sync` and `/health` name neither organization nor
-- project, and RLS hides every repository until an organization is set. As `app.find_task_scope` (0010), this
-- lookup answers the repository's organization and project only when the acting user is an active member there.
CREATE FUNCTION app.find_repository_scope(p_repository_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT r.organization_id, r.project_id
    FROM public.repositories r
    JOIN public.organization_members m
      ON m.organization_id = r.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE r.id = p_repository_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_repository_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_repository_scope(uuid) TO pip_app;
