// Organization invitations (T-119, FR-1.2, OQ-028, OQ-055, OQ-061–OQ-064). The token is stored only as a
// SHA-256 hash (as T-027); the link carries it once. A link arrives before its organization is known, so it is
// looked up through the SECURITY DEFINER function of migrations/0007_invitations.sql.
import { INVITATION_STATUSES, ORGANIZATION_ROLES } from "@pip/contracts";
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { oneOf, tenantIsolation, timestamps } from "./shared.js";
import { organizations, users } from "./tenancy.js";

export { INVITATION_STATUSES };

/**
 * One e-mailed invitation to join an organization with a role. `status` is `pending` until the invitee answers
 * or an admin revokes it; a pending row past `expires_at` reads as `expired`, and is set so when a new
 * invitation to the same e-mail replaces it.
 */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** Lower-case. */
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull().default("pending"),
    /** SHA-256 hex of the token in the link; resend replaces it, so the previous link stops working. */
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** When it was accepted, declined or revoked. */
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // At most one pending invitation per e-mail and organization (OQ-063).
    uniqueIndex("invitations_pending_email_key")
      .on(t.organizationId, sql`lower(${t.email})`)
      .where(sql`status = 'pending'`),
    index("invitations_organization_status_idx").on(t.organizationId, t.status),
    check("invitations_role_check", oneOf("role", ORGANIZATION_ROLES)),
    check("invitations_status_check", oneOf("status", INVITATION_STATUSES)),
    check("invitations_email_check", sql`email = lower(email)`),
    check("invitations_expiry_check", sql`expires_at > sent_at`),
    tenantIsolation(),
  ],
);
