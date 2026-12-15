CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"hint" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "api_tokens_token_hash_check" CHECK (token_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_tokens_name_check" CHECK (char_length(name) between 1 and 100),
	CONSTRAINT "api_tokens_scopes_check" CHECK (cardinality(scopes) >= 1 and scopes <@ array['read', 'write']::text[])
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "integration_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"name" text NOT NULL,
	"key_id" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_secrets_integration_name_key" UNIQUE("integration_id","name"),
	CONSTRAINT "integration_secrets_name_check" CHECK (name ~ '^[a-z][a-z0-9_]{0,62}$'),
	CONSTRAINT "integration_secrets_key_id_check" CHECK (key_id ~ '^[0-9a-f]{16}$'),
	CONSTRAINT "integration_secrets_ciphertext_check" CHECK (octet_length(ciphertext) >= 28)
);
--> statement-breakpoint
ALTER TABLE "integration_secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "integration_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"hint" text NOT NULL,
	"created_by" uuid DEFAULT app.current_user_id(),
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "integration_tokens_token_hash_check" CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "integration_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_member_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."organization_members"("organization_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_tokens" ADD CONSTRAINT "integration_tokens_integration_fk" FOREIGN KEY ("integration_id","project_id","organization_id") REFERENCES "public"."repository_integrations"("id","project_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_tokens_organization_user_idx" ON "api_tokens" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "integration_secrets_key_id_idx" ON "integration_secrets" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "integration_tokens_integration_idx" ON "integration_tokens" USING btree ("integration_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "api_tokens" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "integration_secrets" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "integration_tokens" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint-- Added by hand: a token's hash, hint and scope never change; the app role may only revoke it or rename an
-- API token (NFR-7). Default privileges granted all DML.
REVOKE UPDATE ON "integration_tokens" FROM pip_app;--> statement-breakpoint
GRANT UPDATE ("revoked_at") ON "integration_tokens" TO pip_app;--> statement-breakpoint
REVOKE UPDATE ON "api_tokens" FROM pip_app;--> statement-breakpoint
GRANT UPDATE ("name", "revoked_at") ON "api_tokens" TO pip_app;--> statement-breakpoint
-- Added by hand (OQ-046): a token arrives before its organization is known, and RLS hides every row until
-- one is set. These two lookups are the only way past RLS: by exact hash, live tokens only, hash not returned.
CREATE FUNCTION app.resolve_integration_token(p_token_hash text)
  RETURNS TABLE (token_id uuid, organization_id uuid, project_id uuid, integration_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT t.id, t.organization_id, t.project_id, t.integration_id
    FROM public.integration_tokens t
    WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL
  $$;--> statement-breakpoint
-- An API token works only while its user is an active member of its organization (NFR-17).
CREATE FUNCTION app.resolve_api_token(p_token_hash text)
  RETURNS TABLE (token_id uuid, organization_id uuid, user_id uuid, scopes text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT t.id, t.organization_id, t.user_id, t.scopes
    FROM public.api_tokens t
    JOIN public.organization_members m ON m.organization_id = t.organization_id AND m.user_id = t.user_id
    WHERE t.token_hash = p_token_hash
      AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > now())
      AND m.status = 'active'
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_integration_token(text), app.resolve_api_token(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_integration_token(text), app.resolve_api_token(text) TO pip_app;
