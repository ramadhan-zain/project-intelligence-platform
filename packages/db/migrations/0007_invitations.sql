CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invitations_role_check" CHECK (role in ('owner', 'admin', 'member')),
	CONSTRAINT "invitations_status_check" CHECK (status in ('pending', 'accepted', 'declined', 'revoked', 'expired')),
	CONSTRAINT "invitations_email_check" CHECK (email = lower(email)),
	CONSTRAINT "invitations_expiry_check" CHECK (expires_at > sent_at)
);
--> statement-breakpoint
ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_pending_email_key" ON "invitations" USING btree ("organization_id",lower("email")) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "invitations_organization_status_idx" ON "invitations" USING btree ("organization_id","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "invitations" AS PERMISSIVE FOR ALL TO public USING (organization_id = app.current_org_id()) WITH CHECK (organization_id = app.current_org_id());--> statement-breakpoint
-- Added by hand: an invitation's organization, e-mail, role and inviter never change; the app role may only
-- answer, revoke, expire or resend it (OQ-061). Default privileges granted all DML.
REVOKE UPDATE ON "invitations" FROM pip_app;--> statement-breakpoint
GRANT UPDATE ("status", "token_hash", "sent_at", "expires_at", "responded_at", "updated_at") ON "invitations" TO pip_app;--> statement-breakpoint
-- Added by hand (OQ-064): an invitation link arrives before its organization is known, and RLS hides every
-- row until one is set. This lookup is the only way past RLS: by exact hash, any state (so the caller can say
-- why a link is refused), hash not returned.
CREATE FUNCTION app.find_invitation(p_token_hash text)
  RETURNS TABLE (invitation_id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT i.id, i.organization_id
    FROM public.invitations i
    WHERE i.token_hash = p_token_hash
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_invitation(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.find_invitation(text) TO pip_app;
