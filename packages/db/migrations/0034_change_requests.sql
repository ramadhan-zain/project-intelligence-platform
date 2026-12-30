-- Change requests and approvals (T-081, FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24; OQ-176 – OQ-178). Hand-written
-- functions first: the policies below call them.
-- A share that lets its organization write (`approval`, or another flag) and is not `read_only` (OQ-052).
CREATE FUNCTION app.share_writes(p_project_id uuid, p_flag text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT app.share_allows(p_project_id, p_flag) AND NOT app.share_allows(p_project_id, 'read_only')
  $$;--> statement-breakpoint
-- The project's next `CR-<n>`, one more than the highest, drafts included (a client cannot see drafts). Answers
-- to a member of the project's organization and to a client whose share may raise change requests; a transaction
-- lock per project makes two concurrent callers wait for each other.
CREATE FUNCTION app.next_change_request_code(p_project_id uuid)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    next_number integer;
  BEGIN
    IF NOT (EXISTS (SELECT 1 FROM public.projects p
                    WHERE p.id = p_project_id AND p.organization_id = app.current_org_id())
            OR app.share_writes(p_project_id, 'approval')) THEN
      RAISE EXCEPTION 'project % not found', p_project_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('change_request_code'), hashtext(p_project_id::text));
    SELECT coalesce(max(substring(c.code from 4)::int), 0) + 1 INTO next_number
    FROM public.change_requests c WHERE c.project_id = p_project_id;
    RETURN 'CR-' || next_number;
  END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_writes(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_writes(uuid, text) TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.next_change_request_code(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.next_change_request_code(uuid) TO pip_app;--> statement-breakpoint
-- A client's decision changes the decision and nothing else of the approval (OQ-178); binds the owner too.
CREATE FUNCTION app.approval_share_decision_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app.current_share_project_id() IS NOT NULL AND (
       NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
    OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
    OR NEW.entity_version IS DISTINCT FROM OLD.entity_version
    OR NEW.approval_type IS DISTINCT FROM OLD.approval_type
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by) THEN
    RAISE EXCEPTION 'a client decides an approval and changes nothing else of it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "approvals_share_decision_only" BEFORE UPDATE ON "approvals"
  FOR EACH ROW EXECUTE FUNCTION app.approval_share_decision_only();--> statement-breakpoint
ALTER TABLE "change_requests" ADD COLUMN "proposed" jsonb;--> statement-breakpoint
ALTER TABLE "change_requests" ADD COLUMN "base_version" integer;--> statement-breakpoint
ALTER TABLE "change_requests" ADD COLUMN "created_via" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD COLUMN "change_request_id" uuid;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_change_request_fk" FOREIGN KEY ("change_request_id","project_id","organization_id") REFERENCES "public"."change_requests"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_proposed_check" CHECK (proposed is null or jsonb_typeof(proposed) = 'object');--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_base_version_check" CHECK (base_version is null or base_version >= 1);--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_created_via_check" CHECK (created_via in ('user', 'agent', 'share'));--> statement-breakpoint
CREATE POLICY "share_insert" ON "approvals" AS PERMISSIVE FOR INSERT TO public WITH CHECK (app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id()
        and approval_type = 'internal' and entity_type = 'change_request' and status = 'pending'
        and requested_by = app.current_user_id() and approver_id is null);--> statement-breakpoint
CREATE POLICY "share_update" ON "approvals" AS PERMISSIVE FOR UPDATE TO public USING (app.share_writes(project_id, 'approval') and approval_type = 'client' and status = 'pending') WITH CHECK (app.share_writes(project_id, 'approval') and approval_type = 'client'
        and status in ('approved', 'rejected') and approver_id = app.current_user_id());--> statement-breakpoint
CREATE POLICY "share_insert" ON "change_requests" AS PERMISSIVE FOR INSERT TO public WITH CHECK (app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id()
        and status = 'submitted' and created_by = app.current_user_id() and created_via = 'share');--> statement-breakpoint
CREATE POLICY "share_read" ON "requirement_versions" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, 'approval') and (approval_status = 'approved'
        or exists (select 1 from approvals a
          where a.entity_type = 'requirement' and a.entity_id = requirement_versions.requirement_id
            and a.entity_version = requirement_versions.version and a.approval_type = 'client')));--> statement-breakpoint
CREATE POLICY "share_read" ON "requirements" AS PERMISSIVE FOR SELECT TO public USING (app.share_allows(project_id, 'approval') and (
        exists (select 1 from requirement_versions v
          where v.requirement_id = requirements.id and v.approval_status = 'approved')
        or exists (select 1 from approvals a
          where a.entity_type = 'requirement' and a.entity_id = requirements.id
            and a.entity_version = requirements.version and a.approval_type = 'client' and a.status = 'pending')));--> statement-breakpoint
CREATE POLICY "share_bump" ON "context_versions" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.share_organization_id() and project_id = app.current_share_project_id()
        and kind = 'requirements') WITH CHECK (organization_id = app.share_organization_id() and project_id = app.current_share_project_id()
        and kind = 'requirements');--> statement-breakpoint
CREATE POLICY "share_insert" ON "audit_log" AS PERMISSIVE FOR INSERT TO public WITH CHECK (organization_id = app.share_organization_id() and project_id = app.current_share_project_id()
        and actor_type = 'user' and actor_id = app.current_user_id());--> statement-breakpoint
-- Added by hand: `/api/change-requests/:id` and `/api/approvals/:id` name neither organization nor project. As
-- `app.find_requirement_scope` (0027), these answer only to an active member of the record's organization.
CREATE FUNCTION app.find_change_request_scope(p_change_request_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT c.organization_id, c.project_id
    FROM public.change_requests c
    JOIN public.organization_members m
      ON m.organization_id = c.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE c.id = p_change_request_id
  $$;--> statement-breakpoint
CREATE FUNCTION app.find_approval_scope(p_approval_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT a.organization_id, a.project_id
    FROM public.approvals a
    JOIN public.organization_members m
      ON m.organization_id = a.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE a.id = p_approval_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_change_request_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_change_request_scope(uuid) TO pip_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_approval_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_approval_scope(uuid) TO pip_app;
