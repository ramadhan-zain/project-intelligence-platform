-- Release contents (T-044, FR-4.9, OQ-018, OQ-145): the known commits reachable from each release tag.
CREATE TABLE "release_commits" (
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_commits_repository_sha_key" UNIQUE("repository_id","sha"),
	CONSTRAINT "release_commits_sha_check" CHECK (sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')
);
--> statement-breakpoint
ALTER TABLE "release_commits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "release_commits" ADD CONSTRAINT "release_commits_release_fk" FOREIGN KEY ("release_id","project_id","organization_id") REFERENCES "public"."releases"("id","project_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "release_commits_release_idx" ON "release_commits" USING btree ("release_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "release_commits" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());