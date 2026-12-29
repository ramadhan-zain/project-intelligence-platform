CREATE TABLE "requirement_task_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirement_task_links_requirement_task_key" UNIQUE("requirement_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "requirement_task_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "requirement_task_links" ADD CONSTRAINT "requirement_task_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_task_links" ADD CONSTRAINT "requirement_task_links_requirement_fk" FOREIGN KEY ("requirement_id","project_id","organization_id") REFERENCES "public"."requirements"("id","project_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_task_links" ADD CONSTRAINT "requirement_task_links_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "requirement_task_links_task_idx" ON "requirement_task_links" USING btree ("task_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "requirement_task_links" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand (T-080): `/api/requirements/:requirementId` names neither organization nor project, and RLS hides
-- every requirement until an organization is set. As `app.find_document_scope` (0012), this lookup answers the
-- requirement's organization and project only when the acting user is an active member of that organization.
CREATE FUNCTION app.find_requirement_scope(p_requirement_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT r.organization_id, r.project_id
    FROM public.requirements r
    JOIN public.organization_members m
      ON m.organization_id = r.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE r.id = p_requirement_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_requirement_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_requirement_scope(uuid) TO pip_app;--> statement-breakpoint
-- Context cache (T-061): the links are part of the `requirements` kind.
CREATE TRIGGER requirement_task_links_context_ins AFTER INSERT ON "requirement_task_links" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirement_task_links_context_upd AFTER UPDATE ON "requirement_task_links" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');--> statement-breakpoint
CREATE TRIGGER requirement_task_links_context_del AFTER DELETE ON "requirement_task_links" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.bump_context_version('requirements');
