-- Repository edit and removal (T-122, OQ-077). `version` for `PATCH` with `If-Match`; `removed_at` marks a removed
-- repository: it leaves the project's lists, but its synchronized records stay as history.
ALTER TABLE "repositories" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
-- Added by hand: a removed repository is not found by id (health, resync, edit answer 404).
CREATE OR REPLACE FUNCTION app.find_repository_scope(p_repository_id uuid)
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
    WHERE r.id = p_repository_id AND r.removed_at IS NULL
  $$;
