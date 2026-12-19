CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"entity_version" integer,
	"approval_type" text DEFAULT 'internal' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid DEFAULT app.current_user_id(),
	"approver_id" uuid,
	"decided_at" timestamp with time zone,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approvals_entity_type_check" CHECK (entity_type in ('requirement', 'change_request', 'deliverable', 'design_reference')),
	CONSTRAINT "approvals_approval_type_check" CHECK (approval_type in ('internal', 'client')),
	CONSTRAINT "approvals_status_check" CHECK (status in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "approvals_decision_check" CHECK ((status in ('approved', 'rejected')) = (decided_at is not null and approver_id is not null)),
	CONSTRAINT "approvals_entity_version_check" CHECK (entity_version is null or (entity_type = 'requirement' and entity_version >= 1))
);
--> statement-breakpoint
ALTER TABLE "approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"code" text NOT NULL,
	"requirement_id" uuid,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"impact" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_requests_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "change_requests_project_code_key" UNIQUE("project_id","code"),
	CONSTRAINT "change_requests_code_check" CHECK (code ~ '^CR-[1-9][0-9]*$'),
	CONSTRAINT "change_requests_status_check" CHECK (status in ('draft', 'submitted', 'approved', 'rejected', 'implemented', 'withdrawn')),
	CONSTRAINT "change_requests_impact_check" CHECK (jsonb_typeof(impact) = 'array')
);
--> statement-breakpoint
ALTER TABLE "change_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "design_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"requirement_id" uuid,
	"task_id" uuid,
	"approval_status" text DEFAULT 'not_requested' NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_references_url_check" CHECK (url ~ '^https?://'),
	CONSTRAINT "design_references_approval_status_check" CHECK (approval_status in ('not_requested', 'pending', 'approved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "design_references" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "project_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"shared_with_organization_id" uuid NOT NULL,
	"permissions" text[] NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "project_shares_other_organization_check" CHECK (shared_with_organization_id <> organization_id),
	CONSTRAINT "project_shares_permissions_check" CHECK (cardinality(permissions) >= 1 and permissions <@ array['read_only', 'task_visibility', 'document_visibility', 'approval', 'comment']::text[]),
	CONSTRAINT "project_shares_revoked_check" CHECK (revoked_by is null or revoked_at is not null)
);
--> statement-breakpoint
ALTER TABLE "project_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "qa_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"requirement_id" uuid,
	"title" text NOT NULL,
	"test_status" text DEFAULT 'planned' NOT NULL,
	"result" text,
	"notes" text DEFAULT '' NOT NULL,
	"tester_id" uuid DEFAULT app.current_user_id(),
	"tested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_results_target_check" CHECK (task_id is not null or requirement_id is not null),
	CONSTRAINT "qa_results_test_status_check" CHECK (test_status in ('planned', 'in_progress', 'completed')),
	CONSTRAINT "qa_results_result_check" CHECK (result in ('passed', 'failed', 'blocked', 'skipped')),
	CONSTRAINT "qa_results_completed_check" CHECK ((test_status = 'completed') = (result is not null)),
	CONSTRAINT "qa_results_tested_at_check" CHECK (test_status <> 'completed' or tested_at is not null)
);
--> statement-breakpoint
ALTER TABLE "qa_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "requirement_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"acceptance_criteria" text NOT NULL,
	"priority" text,
	"status" text NOT NULL,
	"approval_status" text DEFAULT 'not_requested' NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"changed_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirement_versions_requirement_version_key" UNIQUE("requirement_id","version"),
	CONSTRAINT "requirement_versions_version_check" CHECK (version >= 1),
	CONSTRAINT "requirement_versions_status_check" CHECK (status in ('draft', 'in_review', 'approved', 'implemented', 'verified', 'obsolete')),
	CONSTRAINT "requirement_versions_priority_check" CHECK (priority in ('low', 'medium', 'high', 'urgent')),
	CONSTRAINT "requirement_versions_approval_status_check" CHECK (approval_status in ('not_requested', 'pending', 'approved', 'rejected')),
	CONSTRAINT "requirement_versions_approved_check" CHECK ((approval_status = 'approved') = (approved_at is not null))
);
--> statement-breakpoint
ALTER TABLE "requirement_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"priority" text,
	"acceptance_criteria" text DEFAULT '' NOT NULL,
	"approval_status" text DEFAULT 'not_requested' NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirements_id_project_organization_key" UNIQUE("id","project_id","organization_id"),
	CONSTRAINT "requirements_project_code_key" UNIQUE("project_id","code"),
	CONSTRAINT "requirements_code_check" CHECK (code ~ '^[A-Za-z][A-Za-z0-9_.-]*$'),
	CONSTRAINT "requirements_status_check" CHECK (status in ('draft', 'in_review', 'approved', 'implemented', 'verified', 'obsolete')),
	CONSTRAINT "requirements_priority_check" CHECK (priority in ('low', 'medium', 'high', 'urgent')),
	CONSTRAINT "requirements_approval_status_check" CHECK (approval_status in ('not_requested', 'pending', 'approved', 'rejected')),
	CONSTRAINT "requirements_version_check" CHECK (version >= 1)
);
--> statement-breakpoint
ALTER TABLE "requirements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_requirement_fk" FOREIGN KEY ("requirement_id","project_id","organization_id") REFERENCES "public"."requirements"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_requirement_fk" FOREIGN KEY ("requirement_id","project_id","organization_id") REFERENCES "public"."requirements"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_shared_with_organization_id_organizations_id_fk" FOREIGN KEY ("shared_with_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_tester_id_users_id_fk" FOREIGN KEY ("tester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_task_fk" FOREIGN KEY ("task_id","project_id","organization_id") REFERENCES "public"."tasks"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_requirement_fk" FOREIGN KEY ("requirement_id","project_id","organization_id") REFERENCES "public"."requirements"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_requirement_fk" FOREIGN KEY ("requirement_id","project_id","organization_id") REFERENCES "public"."requirements"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_project_fk" FOREIGN KEY ("project_id","organization_id") REFERENCES "public"."projects"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approvals_entity_idx" ON "approvals" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "design_references_project_idx" ON "design_references" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_shares_live_key" ON "project_shares" USING btree ("project_id","shared_with_organization_id") WHERE revoked_at is null;--> statement-breakpoint
CREATE INDEX "project_shares_shared_with_idx" ON "project_shares" USING btree ("shared_with_organization_id");--> statement-breakpoint
CREATE INDEX "qa_results_task_idx" ON "qa_results" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "qa_results_requirement_idx" ON "qa_results" USING btree ("requirement_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "approvals" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "change_requests" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "design_references" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "project_shares" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "shared_with_read" ON "project_shares" AS PERMISSIVE FOR SELECT TO public USING (shared_with_organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "qa_results" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "requirement_versions" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "requirements" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand (T-026): an approved requirement version never changes (FR-2.3); a version not yet approved
-- may. A trigger, not a REVOKE, because approving is itself an UPDATE of the row; it binds the owner too.
CREATE FUNCTION app.requirement_version_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.approval_status = 'approved' THEN
    RAISE EXCEPTION 'requirement version % is approved and cannot change', OLD.version
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "requirement_versions_frozen" BEFORE UPDATE OR DELETE ON "requirement_versions"
  FOR EACH ROW EXECUTE FUNCTION app.requirement_version_frozen();
