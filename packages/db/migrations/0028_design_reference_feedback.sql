CREATE TABLE "design_reference_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"design_reference_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "design_reference_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_references" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Moved by hand: the comments' foreign key needs this key to exist first.
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_id_project_organization_key" UNIQUE("id","project_id","organization_id");--> statement-breakpoint
ALTER TABLE "design_reference_comments" ADD CONSTRAINT "design_reference_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_reference_comments" ADD CONSTRAINT "design_reference_comments_reference_fk" FOREIGN KEY ("design_reference_id","project_id","organization_id") REFERENCES "public"."design_references"("id","project_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_reference_comments_reference_idx" ON "design_reference_comments" USING btree ("design_reference_id");--> statement-breakpoint
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_version_check" CHECK (version >= 1);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "design_reference_comments" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand (T-083): `/api/design-references/:id` names neither organization nor project, and RLS hides every
-- design reference until an organization is set. As `app.find_requirement_scope` (0027), this lookup answers the
-- reference's organization and project only when the acting user is an active member of that organization.
CREATE FUNCTION app.find_design_reference_scope(p_design_reference_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT d.organization_id, d.project_id
    FROM public.design_references d
    JOIN public.organization_members m
      ON m.organization_id = d.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE d.id = p_design_reference_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_design_reference_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_design_reference_scope(uuid) TO pip_app;
