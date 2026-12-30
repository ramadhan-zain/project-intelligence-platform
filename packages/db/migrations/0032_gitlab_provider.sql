-- T-095 (FR-4.10, OQ-173): GitLab joins GitHub behind the provider boundary. A webhook names a repository by its
-- provider id before any organization is known; this definer looks it up across organizations for any provider,
-- with the provider's integration of it (adapter type = provider), like app.find_github_repositories (0020).
CREATE FUNCTION app.find_provider_repositories(p_provider text, p_external_id text)
  RETURNS TABLE (organization_id uuid, project_id uuid, repository_id uuid, default_branch text,
                 integration_id uuid, integration_status text, sync_mode text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT r.organization_id, r.project_id, r.id, r.default_branch, i.id, i.status, i.sync_mode
    FROM public.repositories r
    LEFT JOIN public.repository_integrations i ON i.repository_id = r.id AND i.adapter_type = r.provider
    WHERE r.provider = p_provider AND lower(r.external_id) = lower(p_external_id) AND r.removed_at IS NULL
    ORDER BY r.organization_id, r.id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_provider_repositories(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_provider_repositories(text, text) TO pip_app;--> statement-breakpoint
ALTER TABLE "repositories" DROP CONSTRAINT "repositories_provider_check";--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_provider_check" CHECK (provider in ('github', 'gitlab'));