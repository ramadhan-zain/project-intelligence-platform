ALTER TABLE "projects" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Added by hand (OQ-070): `/api/projects/:projectId` names no organization, and RLS hides every project until
-- one is set. This lookup is the only way past RLS for a project: it answers the project's organization only
-- when the acting user (`app.user_id`) is an active member of it, so it tells nobody else that a project exists.
CREATE FUNCTION app.find_project_organization(p_project_id uuid)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT p.organization_id
    FROM public.projects p
    JOIN public.organization_members m
      ON m.organization_id = p.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE p.id = p_project_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_project_organization(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_project_organization(uuid) TO pip_app;
