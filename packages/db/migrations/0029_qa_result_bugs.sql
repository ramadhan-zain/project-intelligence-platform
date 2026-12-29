ALTER TABLE "qa_results" ADD COLUMN "bug_task_id" uuid;--> statement-breakpoint
ALTER TABLE "qa_results" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_bug_task_fk" FOREIGN KEY ("bug_task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qa_results_bug_task_key" ON "qa_results" USING btree ("bug_task_id");--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_bug_check" CHECK (bug_task_id is null or result = 'failed');--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_version_check" CHECK (version >= 1);--> statement-breakpoint
-- Added by hand (T-084): `/api/qa-results/:id` names neither organization nor project, and RLS hides every QA
-- result until an organization is set. As `app.find_design_reference_scope` (0028), this lookup answers the result's
-- organization and project only when the acting user is an active member of that organization.
CREATE FUNCTION app.find_qa_result_scope(p_qa_result_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT q.organization_id, q.project_id
    FROM public.qa_results q
    JOIN public.organization_members m
      ON m.organization_id = q.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE q.id = p_qa_result_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_qa_result_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_qa_result_scope(uuid) TO pip_app;
