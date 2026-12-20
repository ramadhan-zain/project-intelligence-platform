CREATE TABLE "sync_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_external_id" text NOT NULL,
	"entity_id" uuid,
	"field" text NOT NULL,
	"reason" text NOT NULL,
	"owner" text,
	"incoming" jsonb NOT NULL,
	"current" jsonb NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_conflicts_event_field_key" UNIQUE("event_id","field"),
	CONSTRAINT "sync_conflicts_resolved_check" CHECK (resolved_at is not null or resolved_by is null)
);
--> statement-breakpoint
ALTER TABLE "sync_conflicts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task_versions" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "assignee_external_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "parent_external_id" text;--> statement-breakpoint
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_event_fk" FOREIGN KEY ("event_id","project_id","organization_id") REFERENCES "public"."project_events"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_conflicts_project_open_idx" ON "sync_conflicts" USING btree ("project_id","created_at") WHERE resolved_at is null;--> statement-breakpoint
ALTER TABLE "task_versions" ADD CONSTRAINT "task_versions_event_fk" FOREIGN KEY ("event_id","project_id","organization_id") REFERENCES "public"."project_events"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sync_conflicts" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());