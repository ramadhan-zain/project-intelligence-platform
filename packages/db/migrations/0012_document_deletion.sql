ALTER TABLE "documents" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_deleted_check" CHECK (deleted_by is null or deleted_at is not null);--> statement-breakpoint
-- Added by hand (T-035): `/api/documents/:documentId` names neither organization nor project, and RLS hides every
-- document until an organization is set. As `app.find_task_scope` (0010), this lookup answers the document's
-- organization and project only when the acting user is an active member of that organization; a deleted
-- document has none.
CREATE FUNCTION app.find_document_scope(p_document_id uuid)
  RETURNS TABLE (organization_id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT d.organization_id, d.project_id
    FROM public.documents d
    JOIN public.organization_members m
      ON m.organization_id = d.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE d.id = p_document_id AND d.deleted_at IS NULL
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_document_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_document_scope(uuid) TO pip_app;
