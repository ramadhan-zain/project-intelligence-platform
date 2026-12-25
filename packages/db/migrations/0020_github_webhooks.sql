-- GitHub App webhooks (T-040, OQ-138). A delivery names a repository by its full name before any organization is
-- known, and RLS hides every row until one is set. This lookup is the only way past RLS for it: the registered,
-- not removed GitHub repositories of that name in any organization, with their GitHub integration if any; ids,
-- default branch, status and sync mode only. The API calls it after verifying the delivery's signature.
CREATE FUNCTION app.find_github_repositories(p_full_name text)
  RETURNS TABLE (organization_id uuid, project_id uuid, repository_id uuid, default_branch text,
                 integration_id uuid, integration_status text, sync_mode text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT r.organization_id, r.project_id, r.id, r.default_branch, i.id, i.status, i.sync_mode
    FROM public.repositories r
    LEFT JOIN public.repository_integrations i ON i.repository_id = r.id AND i.adapter_type = 'github'
    WHERE r.provider = 'github' AND lower(r.external_id) = lower(p_full_name) AND r.removed_at IS NULL
    ORDER BY r.organization_id, r.id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_github_repositories(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_github_repositories(text) TO pip_app;
