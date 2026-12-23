-- Retention (T-056, NFR-14, OQ-023, OQ-135). The daily job lists the organizations, then works in each one's tenant
-- context: dropping an old raw payload (`project_events.payload = null`) and pruning old sync runs are ordinary
-- RLS-scoped writes; the audit log is append-only for pip_app (0003), so its pruning goes through the narrow
-- function below. Document versions are kept (OQ-023).

-- The organization ids, nothing else, so a maintenance job can enter each tenant context in turn.
CREATE FUNCTION app.maintenance_organization_ids()
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT id FROM public.organizations ORDER BY id $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.maintenance_organization_ids() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.maintenance_organization_ids() TO pip_app;--> statement-breakpoint

-- Deletes the current organization's audit entries older than `p_before` and answers how many. Refuses a cut-off
-- less than one year back (OQ-135), so the app role cannot use it to erase recent history.
CREATE FUNCTION app.prune_audit_log(p_before timestamptz)
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    v_count bigint;
  BEGIN
    IF app.current_org_id() IS NULL THEN
      RAISE EXCEPTION 'prune_audit_log needs a tenant context';
    END IF;
    IF p_before > now() - interval '365 days' THEN
      RAISE EXCEPTION 'audit retention below the one-year floor: %', p_before;
    END IF;
    DELETE FROM public.audit_log
    WHERE organization_id = app.current_org_id() AND created_at < p_before;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.prune_audit_log(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.prune_audit_log(timestamptz) TO pip_app;
