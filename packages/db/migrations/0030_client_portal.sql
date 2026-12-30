-- Added by hand (T-082, FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, OQ-052, OQ-168): the client portal reads a shared
-- project in the shared-with organization's own tenant context, never by setting the project's organization
-- (ARCHITECTURE §3). `withShare` sets `app.share_project_id` next to `app.org_id`; each `share_read` policy below
-- lets such a transaction read the rows of that project only, only while the current organization holds a live
-- share of it carrying the policy's flag, and only for an active member of the current organization. Outside
-- `withShare` the setting is unset and no policy branch matches. Read only: no share policy covers a write.
CREATE FUNCTION app.current_share_project_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.share_project_id', true), '')::uuid $$;--> statement-breakpoint
CREATE FUNCTION app.share_allows(p_project_id uuid, p_flag text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT coalesce(p_project_id = app.current_share_project_id(), false)
      AND EXISTS (
        SELECT 1
        FROM public.project_shares s
        JOIN public.organization_members m
          ON m.organization_id = s.shared_with_organization_id
         AND m.user_id = app.current_user_id()
         AND m.status = 'active'
        WHERE s.project_id = p_project_id
          AND s.shared_with_organization_id = app.current_org_id()
          AND s.revoked_at IS NULL
          AND (p_flag IS NULL OR p_flag = ANY (s.permissions))
      )
  $$;--> statement-breakpoint
-- The organization whose project the portal transaction opened, for its name.
CREATE FUNCTION app.share_organization_id()
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT p.organization_id
    FROM public.projects p
    WHERE p.id = app.current_share_project_id()
      AND app.share_allows(p.id, null)
  $$;--> statement-breakpoint
-- `/api/portal/projects/:projectId` names no organization: the live shares of the project held by an organization
-- the acting user is an active member of. Nobody else learns that the project or a share exists.
CREATE FUNCTION app.find_project_shares(p_project_id uuid)
  RETURNS TABLE (share_id uuid, organization_id uuid, shared_with_organization_id uuid, permissions text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT s.id, s.organization_id, s.shared_with_organization_id, s.permissions
    FROM public.project_shares s
    JOIN public.organization_members m
      ON m.organization_id = s.shared_with_organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE s.project_id = p_project_id
      AND s.revoked_at IS NULL
    ORDER BY s.created_at, s.id
  $$;--> statement-breakpoint
-- The projects shared with the current organization, for its active members: what its project list shows.
CREATE FUNCTION app.list_shared_projects()
  RETURNS TABLE (share_id uuid, project_id uuid, project_name text, project_status text,
                 organization_id uuid, organization_name text, permissions text[], shared_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT s.id, p.id, p.name, p.status, o.id, o.name, s.permissions, s.created_at
    FROM public.project_shares s
    JOIN public.projects p ON p.id = s.project_id AND p.organization_id = s.organization_id
    JOIN public.organizations o ON o.id = s.organization_id
    WHERE s.shared_with_organization_id = app.current_org_id()
      AND s.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM public.organization_members m
                  WHERE m.organization_id = app.current_org_id()
                    AND m.user_id = app.current_user_id()
                    AND m.status = 'active')
    ORDER BY p.name, p.id
  $$;--> statement-breakpoint
-- A manager names the organization to share with by its slug (OQ-166); RLS hides other organizations. Answers
-- only to an active member of the current organization, and only the id and name.
CREATE FUNCTION app.find_organization_by_slug(p_slug text)
  RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT o.id, o.name
    FROM public.organizations o
    WHERE o.slug = p_slug
      AND EXISTS (SELECT 1 FROM public.organization_members m
                  WHERE m.organization_id = app.current_org_id()
                    AND m.user_id = app.current_user_id()
                    AND m.status = 'active')
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_allows(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_allows(uuid, text) TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_organization_id() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_organization_id() TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_project_shares(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_project_shares(uuid) TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.list_shared_projects() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.list_shared_projects() TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_organization_by_slug(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_organization_by_slug(text) TO pip_app;--> statement-breakpoint
CREATE POLICY "share_read" ON "approvals" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, null) and approval_type = 'client');--> statement-breakpoint
CREATE POLICY "share_read" ON "change_requests" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, null) and status <> 'draft');--> statement-breakpoint
CREATE POLICY "share_read" ON "documents" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, 'document_visibility') and visibility = 'shared' and deleted_at is null);--> statement-breakpoint
CREATE POLICY "share_read" ON "releases" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, null));--> statement-breakpoint
CREATE POLICY "share_read" ON "milestones" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, null));--> statement-breakpoint
CREATE POLICY "share_read" ON "tasks" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, 'task_visibility'));--> statement-breakpoint
CREATE POLICY "share_partner_read" ON "organizations" AS PERMISSIVE FOR SELECT TO public USING (exists (select 1 from project_shares s
        where s.shared_with_organization_id = organizations.id and s.organization_id = app.current_org_id()));--> statement-breakpoint
CREATE POLICY "share_read" ON "organizations" AS PERMISSIVE FOR SELECT TO public USING (id = app.share_organization_id());--> statement-breakpoint
CREATE POLICY "share_read" ON "projects" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(id, null));