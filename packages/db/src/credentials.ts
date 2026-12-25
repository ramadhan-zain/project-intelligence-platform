// Integration secrets, integration tokens and API tokens (T-027, NFR-7, NFR-8, AC-29). Formats: OQ-021, OQ-046.
// Plaintext only ever leaves as a `Secret`, which logs as `[redacted]`. Setting or replacing a secret and creating or
// revoking a token are audited (OQ-030); the audit entry never holds a value, ciphertext or hash.
import { and, count, desc, eq, getTableColumns, gt, isNull, ne, or, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import {
  decryptSecret,
  encryptSecret,
  generateToken,
  type Keyring,
  reencryptSecret,
  type Secret,
  type TokenKind,
  tokenHashFor,
} from "./crypto.js";
import {
  type API_TOKEN_SCOPES,
  apiTokens,
  integrationSecrets,
  integrationTokens,
} from "./schema/credentials.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

// --- Integration secrets ---

export interface IntegrationSecretRef {
  organizationId: string;
  projectId: string;
  integrationId: string;
  /** e.g. `webhook_secret`, `access_token`. */
  name: string;
}

/** Associated data: a ciphertext only decrypts on the row it was written for (NFR-7). */
const secretContext = (integrationId: string, name: string) => `integration_secret:${integrationId}:${name}`;

/**
 * Encrypts `value` with the current key and stores it, replacing an earlier value of the same name; audited as
 * `integration_secret.set`, or `integration_secret.rotated` when it replaces one.
 */
export async function storeIntegrationSecret(
  tx: TenantTransaction,
  keyring: Keyring,
  ref: IntegrationSecretRef,
  value: string | Secret,
): Promise<void> {
  const plaintext = typeof value === "string" ? value : value.reveal();
  const { keyId, ciphertext } = encryptSecret(keyring, plaintext, secretContext(ref.integrationId, ref.name));
  const [row] = await tx
    .insert(integrationSecrets)
    .values({ ...ref, keyId, ciphertext })
    .onConflictDoUpdate({
      target: [integrationSecrets.integrationId, integrationSecrets.name],
      set: { keyId, ciphertext, updatedAt: new Date() },
    })
    // `xmax = 0` only on a freshly inserted row: false means an earlier value was replaced.
    .returning({ id: integrationSecrets.id, inserted: sql<boolean>`xmax = 0` });
  if (!row) throw new Error("integration secret not stored");
  await recordAudit(tx, {
    action: row.inserted ? "integration_secret.set" : "integration_secret.rotated",
    targetType: "integration_secret",
    targetId: row.id,
    projectId: ref.projectId,
    after: { integration_id: ref.integrationId, name: ref.name },
  });
}

/** The decrypted secret, or null if the integration has none of that name. */
export async function readIntegrationSecret(
  tx: TenantTransaction,
  keyring: Keyring,
  integrationId: string,
  name: string,
): Promise<Secret | null> {
  const [row] = await tx
    .select({ keyId: integrationSecrets.keyId, ciphertext: integrationSecrets.ciphertext })
    .from(integrationSecrets)
    .where(and(eq(integrationSecrets.integrationId, integrationId), eq(integrationSecrets.name, name)));
  return row ? decryptSecret(keyring, row, secretContext(integrationId, name)) : null;
}

/**
 * Re-encrypts every secret not on the current key and returns how many changed. Run as the owner role
 * (`pnpm db:rotate-secrets`): it crosses organizations. A row changed meanwhile is left for the next run.
 */
export async function rotateIntegrationSecrets(
  db: Database,
  keyring: Keyring,
  batchSize = 100,
): Promise<number> {
  let rotated = 0;
  for (;;) {
    const rows = await db
      .select()
      .from(integrationSecrets)
      .where(ne(integrationSecrets.keyId, keyring.currentKeyId))
      .orderBy(integrationSecrets.id)
      .limit(batchSize);
    if (rows.length === 0) return rotated;
    for (const row of rows) {
      const next = reencryptSecret(keyring, row, secretContext(row.integrationId, row.name));
      const updated = await db
        .update(integrationSecrets)
        .set({ keyId: next.keyId, ciphertext: next.ciphertext, updatedAt: new Date() })
        .where(and(eq(integrationSecrets.id, row.id), eq(integrationSecrets.keyId, row.keyId)))
        .returning({ id: integrationSecrets.id });
      rotated += updated.length;
    }
  }
}

// --- Tokens ---

const { tokenHash: _ih, ...integrationTokenColumns } = getTableColumns(integrationTokens);
const { tokenHash: _ah, ...apiTokenColumns } = getTableColumns(apiTokens);

/** A stored token without its hash. */
export type IntegrationToken = Omit<typeof integrationTokens.$inferSelect, "tokenHash">;
export type ApiToken = Omit<typeof apiTokens.$inferSelect, "tokenHash">;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export interface IssuedToken<T> {
  /** Shown to its owner once; only its hash is stored. */
  token: Secret;
  record: T;
}

export async function createIntegrationToken(
  tx: TenantTransaction,
  ref: Omit<IntegrationSecretRef, "name">,
): Promise<IssuedToken<IntegrationToken>> {
  const { token, hash, hint } = generateToken("integration");
  const [record] = await tx
    .insert(integrationTokens)
    .values({ ...ref, tokenHash: hash, hint })
    .returning(integrationTokenColumns);
  if (!record) throw new Error("integration token not stored");
  await recordAudit(tx, {
    action: "integration_token.created",
    targetType: "integration_token",
    targetId: record.id,
    projectId: record.projectId,
    after: { integration_id: record.integrationId, hint: record.hint },
  });
  return { token, record };
}

export interface NewApiToken {
  organizationId: string;
  userId: string;
  name: string;
  scopes: ApiTokenScope[];
  expiresAt?: Date | null;
}

export async function createApiToken(
  tx: TenantTransaction,
  values: NewApiToken,
): Promise<IssuedToken<ApiToken>> {
  const { token, hash, hint } = generateToken("api");
  const [record] = await tx
    .insert(apiTokens)
    .values({ ...values, tokenHash: hash, hint })
    .returning(apiTokenColumns);
  if (!record) throw new Error("API token not stored");
  await recordAudit(tx, {
    action: "api_token.created",
    targetType: "api_token",
    targetId: record.id,
    after: {
      user_id: record.userId,
      name: record.name,
      scopes: record.scopes,
      hint: record.hint,
      expires_at: record.expiresAt?.toISOString() ?? null,
    },
  });
  return { token, record };
}

/** True if the token was live and is now revoked, and audited; refused from the next lookup on (NFR-17). */
export async function revokeIntegrationToken(tx: TenantTransaction, id: string): Promise<boolean> {
  const [row] = await tx
    .update(integrationTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(integrationTokens.id, id), isNull(integrationTokens.revokedAt)))
    .returning({
      projectId: integrationTokens.projectId,
      integrationId: integrationTokens.integrationId,
      hint: integrationTokens.hint,
      revokedAt: integrationTokens.revokedAt,
    });
  if (!row) return false;
  const token = { integration_id: row.integrationId, hint: row.hint };
  await recordAudit(tx, {
    action: "integration_token.revoked",
    targetType: "integration_token",
    targetId: id,
    projectId: row.projectId,
    before: { ...token, revoked_at: null },
    after: { ...token, revoked_at: row.revokedAt?.toISOString() ?? null },
  });
  return true;
}

/** As `revokeIntegrationToken`, for an API token. */
export async function revokeApiToken(tx: TenantTransaction, id: string): Promise<boolean> {
  const [row] = await tx
    .update(apiTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
    .returning({
      userId: apiTokens.userId,
      name: apiTokens.name,
      hint: apiTokens.hint,
      revokedAt: apiTokens.revokedAt,
    });
  if (!row) return false;
  const token = { user_id: row.userId, name: row.name, hint: row.hint };
  await recordAudit(tx, {
    action: "api_token.revoked",
    targetType: "api_token",
    targetId: id,
    before: { ...token, revoked_at: null },
    after: { ...token, revoked_at: row.revokedAt?.toISOString() ?? null },
  });
  return true;
}

/** The user's API tokens in the current organization, newest first, revoked ones included (T-062). */
export async function listApiTokens(
  tx: TenantTransaction,
  userId: string,
  page: { offset: number; limit: number },
): Promise<{ items: ApiToken[]; total: number }> {
  const where = eq(apiTokens.userId, userId);
  const items = await tx
    .select(apiTokenColumns)
    .from(apiTokens)
    .where(where)
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id))
    .offset(page.offset)
    .limit(page.limit);
  const [row] = await tx.select({ total: count() }).from(apiTokens).where(where);
  return { items, total: row?.total ?? 0 };
}

/** One API token of the current organization, or null. */
export async function getApiToken(tx: TenantTransaction, id: string): Promise<ApiToken | null> {
  const [row] = await tx.select(apiTokenColumns).from(apiTokens).where(eq(apiTokens.id, id));
  return row ?? null;
}

/** Whether the token is still live: not revoked, not expired (NFR-17; an open SSE stream asks per message). */
export async function isApiTokenLive(tx: TenantTransaction, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.id, id),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, sql`now()`)),
      ),
    );
  return row !== undefined;
}

export interface IntegrationTokenGrant {
  tokenId: string;
  organizationId: string;
  projectId: string;
  integrationId: string;
}

export interface ApiTokenGrant {
  tokenId: string;
  organizationId: string;
  userId: string;
  scopes: ApiTokenScope[];
}

async function resolve<T>(db: Database, kind: TokenKind, presented: string, fn: string): Promise<T | null> {
  const hash = tokenHashFor(kind, presented);
  if (!hash) return null;
  const rows = await db.execute(sql`select * from ${sql.raw(fn)}(${hash})`);
  return (rows[0] as T | undefined) ?? null;
}

/**
 * The integration a presented token belongs to, or null if it is malformed, unknown or revoked. Runs outside
 * a tenant context: this is how the caller learns which organization to open one for.
 */
export async function resolveIntegrationToken(
  db: Database,
  presented: string,
): Promise<IntegrationTokenGrant | null> {
  const row = await resolve<Record<string, string>>(
    db,
    "integration",
    presented,
    "app.resolve_integration_token",
  );
  return row
    ? {
        tokenId: row.token_id as string,
        organizationId: row.organization_id as string,
        projectId: row.project_id as string,
        integrationId: row.integration_id as string,
      }
    : null;
}

/** The user and organization of a live API token whose user is still an active member, or null. */
export async function resolveApiToken(db: Database, presented: string): Promise<ApiTokenGrant | null> {
  const row = await resolve<Record<string, unknown>>(db, "api", presented, "app.resolve_api_token");
  return row
    ? {
        tokenId: row.token_id as string,
        organizationId: row.organization_id as string,
        userId: row.user_id as string,
        scopes: row.scopes as ApiTokenScope[],
      }
    : null;
}
