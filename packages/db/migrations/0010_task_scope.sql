-- Added by hand (T-034, OQ-091): `/api/tasks/:taskId` names neither organization nor project, and RLS hides every
-- task until an organization is set. Like `app.find_project_organization` (0009), this lookup answers the task's
-- organization and project only when the acting user (`app.user_id`) is an active member of that organization.
CREATE FUNCTION app.find_task_scope(p_task_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT t.organization_id, t.project_id
    FROM public.tasks t
    JOIN public.organization_members m
      ON m.organization_id = t.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE t.id = p_task_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_task_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_task_scope(uuid) TO pip_app;
