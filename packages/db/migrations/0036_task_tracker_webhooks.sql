-- T-128 (FR-13.1, FR-3.16; OQ-189): a Linear or Jira webhook queues an incremental sync. The tracker's signing secret
-- is pasted by a manager and kept encrypted on the project's tracker row, all three columns set or none.
ALTER TABLE "task_trackers" ADD COLUMN "webhook_secret_key_id" text;--> statement-breakpoint
ALTER TABLE "task_trackers" ADD COLUMN "webhook_secret_ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "task_trackers" ADD COLUMN "webhook_secret_set_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "task_trackers_webhook_secret_key_idx" ON "task_trackers" USING btree ("webhook_secret_key_id");--> statement-breakpoint
ALTER TABLE "task_trackers" ADD CONSTRAINT "task_trackers_webhook_secret_check" CHECK ((webhook_secret_key_id is null) = (webhook_secret_ciphertext is null) and (webhook_secret_key_id is null) = (webhook_secret_set_at is null) and (webhook_secret_key_id is null or webhook_secret_key_id ~ '^[0-9a-f]{16}$'));--> statement-breakpoint
-- A delivery names its project in the URL before any organization is known; this definer answers that project's
-- encrypted signing secret for the provider, with its organization, only where one is set (like 0020's lookup).
CREATE FUNCTION app.find_task_tracker_webhook(p_project_id uuid, p_provider text)
  RETURNS TABLE (organization_id uuid, tracker_id uuid, secret_key_id text, secret_ciphertext bytea)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT t.organization_id, t.id, t.webhook_secret_key_id, t.webhook_secret_ciphertext
    FROM public.task_trackers t
    WHERE t.project_id = p_project_id AND t.provider = p_provider AND t.webhook_secret_key_id IS NOT NULL
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_task_tracker_webhook(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_task_tracker_webhook(uuid, text) TO pip_app;
