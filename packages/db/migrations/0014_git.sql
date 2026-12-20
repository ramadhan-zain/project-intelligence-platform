-- Moved by hand above the foreign key decision_changes_decision_fk, which needs it.
ALTER TABLE "technical_decisions" ADD CONSTRAINT "technical_decisions_id_project_organization_key" UNIQUE("id","project_id","organization_id");--> statement-breakpoint
CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"name" text NOT NULL,
	"head_sha" text,
	"merged_into_default" boolean DEFAULT false NOT NULL,
	"merged_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branches_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "branches_repository_name_key" UNIQUE("repository_id","name"),
	CONSTRAINT "branches_name_check" CHECK (name <> ''),
	CONSTRAINT "branches_head_sha_check" CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
	CONSTRAINT "branches_merged_at_check" CHECK (merged_at is null or merged_into_default)
);
--> statement-breakpoint
ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "commits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"message" text NOT NULL,
	"author_name" text NOT NULL,
	"author_email" text,
	"author_login" text,
	"committed_at" timestamp with time zone NOT NULL,
	"branch" text,
	"changed_files" text[] DEFAULT '{}'::text[] NOT NULL,
	"url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commits_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "commits_repository_sha_key" UNIQUE("repository_id","sha"),
	CONSTRAINT "commits_sha_check" CHECK (sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')
);
--> statement-breakpoint
ALTER TABLE "commits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "decision_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"commit_id" uuid,
	"pull_request_id" uuid,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_changes_decision_commit_key" UNIQUE("decision_id","commit_id"),
	CONSTRAINT "decision_changes_decision_pull_request_key" UNIQUE("decision_id","pull_request_id"),
	CONSTRAINT "decision_changes_target_check" CHECK (num_nonnulls(commit_id, pull_request_id) = 1),
	CONSTRAINT "decision_changes_source_check" CHECK (source in ('manual', 'adapter', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "decision_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pull_request_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"action" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"event_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_status_history_action_check" CHECK (action in ('opened', 'updated', 'approved', 'changes_requested', 'merged', 'closed')),
	CONSTRAINT "pull_request_status_history_status_check" CHECK (status in ('open', 'closed', 'merged'))
);
--> statement-breakpoint
ALTER TABLE "pull_request_status_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"head_branch" text NOT NULL,
	"base_branch" text NOT NULL,
	"head_sha" text,
	"status" text DEFAULT 'open' NOT NULL,
	"author_name" text,
	"author_login" text,
	"merged_at" timestamp with time zone,
	"merge_commit_sha" text,
	"closed_at" timestamp with time zone,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_requests_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "pull_requests_repository_number_key" UNIQUE("repository_id","number"),
	CONSTRAINT "pull_requests_number_check" CHECK (number >= 1),
	CONSTRAINT "pull_requests_status_check" CHECK (status in ('open', 'closed', 'merged')),
	CONSTRAINT "pull_requests_merged_check" CHECK ((status = 'merged') = (merged_at is not null)),
	CONSTRAINT "pull_requests_head_sha_check" CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
	CONSTRAINT "pull_requests_merge_commit_sha_check" CHECK (merge_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')
);
--> statement-breakpoint
ALTER TABLE "pull_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"name" text,
	"published_at" timestamp with time zone,
	"target_commitish" text,
	"target_commit_sha" text,
	"url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "releases_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "releases_repository_tag_key" UNIQUE("repository_id","tag"),
	CONSTRAINT "releases_tag_check" CHECK (tag <> ''),
	CONSTRAINT "releases_target_commit_sha_check" CHECK (target_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')
);
--> statement-breakpoint
ALTER TABLE "releases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"source" text NOT NULL,
	"suppressed" boolean DEFAULT false NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"branch_id" uuid NOT NULL,
	CONSTRAINT "task_branches_task_item_key" UNIQUE("task_id","branch_id"),
	CONSTRAINT "task_branches_source_check" CHECK (source in ('manual', 'adapter', 'branch', 'description', 'message')),
	CONSTRAINT "task_branches_suppressed_check" CHECK (not suppressed or source = 'manual')
);
--> statement-breakpoint
ALTER TABLE "task_branches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_commits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"source" text NOT NULL,
	"suppressed" boolean DEFAULT false NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"commit_id" uuid NOT NULL,
	CONSTRAINT "task_commits_task_item_key" UNIQUE("task_id","commit_id"),
	CONSTRAINT "task_commits_source_check" CHECK (source in ('manual', 'adapter', 'branch', 'description', 'message')),
	CONSTRAINT "task_commits_suppressed_check" CHECK (not suppressed or source = 'manual')
);
--> statement-breakpoint
ALTER TABLE "task_commits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"source" text NOT NULL,
	"suppressed" boolean DEFAULT false NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pull_request_id" uuid NOT NULL,
	CONSTRAINT "task_pull_requests_task_item_key" UNIQUE("task_id","pull_request_id"),
	CONSTRAINT "task_pull_requests_source_check" CHECK (source in ('manual', 'adapter', 'branch', 'description', 'message')),
	CONSTRAINT "task_pull_requests_suppressed_check" CHECK (not suppressed or source = 'manual')
);
--> statement-breakpoint
ALTER TABLE "task_pull_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commits" ADD CONSTRAINT "commits_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_changes" ADD CONSTRAINT "decision_changes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_changes" ADD CONSTRAINT "decision_changes_decision_fk" FOREIGN KEY ("decision_id","project_id","organization_id") REFERENCES "public"."technical_decisions"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_changes" ADD CONSTRAINT "decision_changes_commit_fk" FOREIGN KEY ("commit_id","project_id","organization_id") REFERENCES "public"."commits"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_changes" ADD CONSTRAINT "decision_changes_pull_request_fk" FOREIGN KEY ("pull_request_id","project_id","organization_id") REFERENCES "public"."pull_requests"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_status_history" ADD CONSTRAINT "pull_request_status_history_pull_request_fk" FOREIGN KEY ("pull_request_id","project_id","organization_id") REFERENCES "public"."pull_requests"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_repository_fk" FOREIGN KEY ("repository_id","project_id","organization_id") REFERENCES "public"."repositories"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_branches" ADD CONSTRAINT "task_branches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_branches" ADD CONSTRAINT "task_branches_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_branches" ADD CONSTRAINT "task_branches_item_fk" FOREIGN KEY ("branch_id","project_id","organization_id") REFERENCES "public"."branches"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_commits" ADD CONSTRAINT "task_commits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_commits" ADD CONSTRAINT "task_commits_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_commits" ADD CONSTRAINT "task_commits_item_fk" FOREIGN KEY ("commit_id","project_id","organization_id") REFERENCES "public"."commits"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_pull_requests" ADD CONSTRAINT "task_pull_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_pull_requests" ADD CONSTRAINT "task_pull_requests_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_pull_requests" ADD CONSTRAINT "task_pull_requests_item_fk" FOREIGN KEY ("pull_request_id","project_id","organization_id") REFERENCES "public"."pull_requests"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commits_project_committed_at_idx" ON "commits" USING btree ("project_id","committed_at");--> statement-breakpoint
CREATE INDEX "decision_changes_commit_idx" ON "decision_changes" USING btree ("commit_id");--> statement-breakpoint
CREATE INDEX "decision_changes_pull_request_idx" ON "decision_changes" USING btree ("pull_request_id");--> statement-breakpoint
CREATE INDEX "pull_request_status_history_pull_request_idx" ON "pull_request_status_history" USING btree ("pull_request_id","occurred_at");--> statement-breakpoint
CREATE INDEX "pull_requests_project_status_idx" ON "pull_requests" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "task_branches_item_idx" ON "task_branches" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "task_commits_item_idx" ON "task_commits" USING btree ("commit_id");--> statement-breakpoint
CREATE INDEX "task_pull_requests_item_idx" ON "task_pull_requests" USING btree ("pull_request_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "branches" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commits" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "decision_changes" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pull_request_status_history" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pull_requests" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "releases" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "task_branches" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "task_commits" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "task_pull_requests" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand: pull request status history is never rewritten (FR-4.5, OQ-109); default privileges granted all DML.
REVOKE UPDATE, DELETE ON "pull_request_status_history" FROM pip_app;
