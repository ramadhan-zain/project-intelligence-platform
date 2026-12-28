-- Implementation summaries (T-065, FR-8.7, OQ-149): one row per task and summary identity, whichever path it came by.
CREATE TABLE "implementation_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"repository_id" uuid,
	"summary" text NOT NULL,
	"changed_files" text[] DEFAULT '{}'::text[] NOT NULL,
	"pull_request_number" integer,
	"commit_shas" text[] DEFAULT '{}'::text[] NOT NULL,
	"digest" text NOT NULL,
	"event_id" uuid,
	"created_via" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "implementation_summaries_task_digest_key" UNIQUE("task_id","digest"),
	CONSTRAINT "implementation_summaries_created_via_check" CHECK (created_via in ('user', 'agent')),
	CONSTRAINT "implementation_summaries_pull_request_check" CHECK (pull_request_number is null or pull_request_number > 0)
);
--> statement-breakpoint
ALTER TABLE "implementation_summaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "implementation_summaries" ADD CONSTRAINT "implementation_summaries_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "implementation_summaries" ADD CONSTRAINT "implementation_summaries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "implementation_summaries" ADD CONSTRAINT "implementation_summaries_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "implementation_summaries_project_idx" ON "implementation_summaries" USING btree ("project_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "implementation_summaries" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand (T-065, OQ-146): `implementation.summary` events stored before this processor existed were skipped
-- as `unsupported_event_type`. Their results are cleared and their enqueue mark reset, so sync recovery (T-055)
-- hands them back to the queue on its next pass; the processor applies each once. Recovery looks back 7 days.
DELETE FROM "sync_results" r USING "project_events" e
  WHERE r.event_id = e.id AND e.event_type = 'implementation.summary'
    AND r.result = 'skipped' AND r.reason = 'unsupported_event_type';--> statement-breakpoint
UPDATE "project_events" e SET "enqueued_at" = NULL
  WHERE e.event_type = 'implementation.summary'
    AND NOT EXISTS (SELECT 1 FROM "sync_results" r WHERE r.event_id = e.id);
