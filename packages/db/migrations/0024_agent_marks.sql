-- Agent-generated marks (T-064, BR-012, OQ-050, OQ-146): agent changes of tasks, agent comments and documents stay
-- agent-generated until a person accepts them; each task version says how its change came; agent events need no
-- integration.
ALTER TABLE "project_events" DROP CONSTRAINT "project_events_integration_check";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "accepted_by" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "created_via" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "accepted_by" uuid;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_versions" ADD COLUMN "via" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "agent_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "accepted_by" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_accepted_check" CHECK (accepted_at is null or origin = 'agent');--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_integration_check" CHECK (integration_id is not null or source_type in ('manual', 'platform', 'agent'));--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_created_via_check" CHECK (created_via in ('user', 'agent'));--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_accepted_check" CHECK (accepted_at is null or created_via = 'agent');--> statement-breakpoint
ALTER TABLE "task_versions" ADD CONSTRAINT "task_versions_via_check" CHECK (via in ('user', 'agent', 'source'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_accepted_check" CHECK (accepted_at is null or agent_changed_at is not null);--> statement-breakpoint
-- Versions written for an event came from the task's source.
UPDATE "task_versions" SET "via" = 'source' WHERE "event_id" IS NOT NULL;
--> statement-breakpoint
-- Added by hand (T-064): `/api/comments/:commentId/accept` names neither organization nor task. As
-- `app.find_document_scope` (0012), this lookup answers the comment's task only when the acting user is an active
-- member of its organization.
CREATE FUNCTION app.find_comment_task(p_comment_id uuid)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT c.task_id
    FROM public.task_comments c
    JOIN public.organization_members m
      ON m.organization_id = c.organization_id
     AND m.user_id = app.current_user_id()
     AND m.status = 'active'
    WHERE c.id = p_comment_id
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_comment_task(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_comment_task(uuid) TO pip_app;
