// Linear and Jira credentials of a project (T-124, FR-13.1; OQ-188). A project manager sets one per provider; its
// token is encrypted on the row (NFR-7) and only ever leaves as a `Secret`. Setting, replacing and removing are
// audited (OQ-030), never with the token. The sync reads the credentials of the repository's project when its
// `.project-sync.yaml` names `tasks.source: linear` or `jira`. The tracker's webhook signing secret (T-128, OQ-189)
// is kept the same way and verifies a delivery that queues the incremental sync of those repositories.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { decryptSecret, encryptSecret, type Keyring, reencryptSecret, type Secret } from "./crypto.js";
import { taskTrackers } from "./schema/task-trackers.js";
import { repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

export type TaskTrackerProvider = "linear" | "jira";

export interface TaskTracker {
  projectId: string;
  provider: TaskTrackerProvider;
  site: string | null;
  email: string | null;
  updatedAt: Date;
  /** When the webhook signing secret was set; null while deliveries are refused (T-128). */
  webhookSecretSetAt: Date | null;
}

const columns = {
  projectId: taskTrackers.projectId,
  provider: sql<TaskTrackerProvider>`${taskTrackers.provider}`,
  site: taskTrackers.site,
  email: taskTrackers.email,
  updatedAt: taskTrackers.updatedAt,
  webhookSecretSetAt: taskTrackers.webhookSecretSetAt,
};

/** Associated data: a ciphertext only decrypts on the row it was written for (NFR-7). */
const tokenContext = (id: string) => `task_tracker_token:${id}`;
const webhookContext = (id: string) => `task_tracker_webhook:${id}`;

/**
 * Sets the project's credentials for `provider`, replacing earlier ones; audited `task_tracker.set`, or
 * `task_tracker.rotated` when it replaces them.
 */
export async function setTaskTracker(
  tx: TenantTransaction,
  keyring: Keyring,
  input: {
    projectId: string;
    provider: TaskTrackerProvider;
    site?: string | null;
    email?: string | null;
    token: string | Secret;
  },
): Promise<TaskTracker> {
  const [existing] = await tx
    .select({ id: taskTrackers.id })
    .from(taskTrackers)
    .where(and(eq(taskTrackers.projectId, input.projectId), eq(taskTrackers.provider, input.provider)))
    .for("update");
  const id = existing?.id ?? crypto.randomUUID();
  const plaintext = typeof input.token === "string" ? input.token : input.token.reveal();
  const { keyId, ciphertext } = encryptSecret(keyring, plaintext, tokenContext(id));
  const values = {
    site: input.site ?? null,
    email: input.email ?? null,
    tokenKeyId: keyId,
    tokenCiphertext: ciphertext,
  };
  const [row] = existing
    ? await tx
        .update(taskTrackers)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(taskTrackers.id, id))
        .returning(columns)
    : await tx
        .insert(taskTrackers)
        .values({
          id,
          organizationId: sql`app.current_org_id()`,
          projectId: input.projectId,
          provider: input.provider,
          ...values,
        })
        .returning(columns);
  if (!row) throw new Error("task tracker not stored");
  await recordAudit(tx, {
    action: existing ? "task_tracker.rotated" : "task_tracker.set",
    targetType: "task_tracker",
    targetId: id,
    projectId: input.projectId,
    after: { provider: input.provider, site: values.site, email: values.email },
  });
  return row;
}

/** The project's credentials, by provider, without their tokens. */
export async function listTaskTrackers(tx: TenantTransaction, projectId: string): Promise<TaskTracker[]> {
  return tx
    .select(columns)
    .from(taskTrackers)
    .where(eq(taskTrackers.projectId, projectId))
    .orderBy(asc(taskTrackers.provider));
}

/** Removes the project's credentials for `provider`; audited `task_tracker.removed`. False when there were none. */
export async function removeTaskTracker(
  tx: TenantTransaction,
  projectId: string,
  provider: TaskTrackerProvider,
): Promise<boolean> {
  const [row] = await tx
    .delete(taskTrackers)
    .where(and(eq(taskTrackers.projectId, projectId), eq(taskTrackers.provider, provider)))
    .returning({ id: taskTrackers.id, site: taskTrackers.site, email: taskTrackers.email });
  if (!row) return false;
  await recordAudit(tx, {
    action: "task_tracker.removed",
    targetType: "task_tracker",
    targetId: row.id,
    projectId,
    before: { provider, site: row.site, email: row.email },
  });
  return true;
}

/**
 * Sets the tracker's webhook signing secret (T-128, OQ-189), replacing an earlier one; audited
 * `task_tracker.webhook_set`, never with the secret. Null when the project has no credentials for `provider`.
 */
export async function setTaskTrackerWebhook(
  tx: TenantTransaction,
  keyring: Keyring,
  input: { projectId: string; provider: TaskTrackerProvider; secret: string | Secret },
): Promise<TaskTracker | null> {
  const [existing] = await tx
    .select({ id: taskTrackers.id, setAt: taskTrackers.webhookSecretSetAt })
    .from(taskTrackers)
    .where(and(eq(taskTrackers.projectId, input.projectId), eq(taskTrackers.provider, input.provider)))
    .for("update");
  if (!existing) return null;
  const plaintext = typeof input.secret === "string" ? input.secret : input.secret.reveal();
  const { keyId, ciphertext } = encryptSecret(keyring, plaintext, webhookContext(existing.id));
  const [row] = await tx
    .update(taskTrackers)
    .set({ webhookSecretKeyId: keyId, webhookSecretCiphertext: ciphertext, webhookSecretSetAt: new Date() })
    .where(eq(taskTrackers.id, existing.id))
    .returning(columns);
  if (!row) throw new Error("task tracker webhook not stored");
  await recordAudit(tx, {
    action: "task_tracker.webhook_set",
    targetType: "task_tracker",
    targetId: existing.id,
    projectId: input.projectId,
    after: { provider: input.provider, replaced: existing.setAt !== null },
  });
  return row;
}

/** Removes the webhook signing secret: deliveries are refused again; audited. False when none was set. */
export async function removeTaskTrackerWebhook(
  tx: TenantTransaction,
  projectId: string,
  provider: TaskTrackerProvider,
): Promise<boolean> {
  const [row] = await tx
    .update(taskTrackers)
    .set({ webhookSecretKeyId: null, webhookSecretCiphertext: null, webhookSecretSetAt: null })
    .where(
      and(
        eq(taskTrackers.projectId, projectId),
        eq(taskTrackers.provider, provider),
        sql`${taskTrackers.webhookSecretKeyId} is not null`,
      ),
    )
    .returning({ id: taskTrackers.id });
  if (!row) return false;
  await recordAudit(tx, {
    action: "task_tracker.webhook_removed",
    targetType: "task_tracker",
    targetId: row.id,
    projectId,
    before: { provider },
  });
  return true;
}

/**
 * The webhook signing secret of the project's `provider` tracker, decrypted, with its organization; null when the
 * project has none (or does not exist). Called before any tenant is known, through a definer function (0036).
 */
export async function findTaskTrackerWebhook(
  db: Database,
  keyring: Keyring,
  projectId: string,
  provider: TaskTrackerProvider,
): Promise<{ organizationId: string; secret: Secret } | null> {
  const rows = (await db.execute(
    sql`select * from app.find_task_tracker_webhook(${projectId}::uuid, ${provider})`,
  )) as unknown as {
    organization_id: string;
    tracker_id: string;
    secret_key_id: string;
    secret_ciphertext: Buffer;
  }[];
  const row = rows[0];
  if (!row) return null;
  const secret = decryptSecret(
    keyring,
    { keyId: row.secret_key_id, ciphertext: Buffer.from(row.secret_ciphertext) },
    webhookContext(row.tracker_id),
  );
  return { organizationId: row.organization_id, secret };
}

/**
 * The project's integrations whose last sync found `tasks.source: <provider>` (`configuration.task_source`), connected
 * (active or error): what a tracker webhook queues an incremental sync of.
 */
export async function listTrackerIntegrations(
  tx: TenantTransaction,
  projectId: string,
  provider: TaskTrackerProvider,
): Promise<string[]> {
  const rows = await tx
    .select({ id: repositoryIntegrations.id })
    .from(repositoryIntegrations)
    .where(
      and(
        eq(repositoryIntegrations.projectId, projectId),
        sql`${repositoryIntegrations.configuration}->>'task_source' = ${provider}`,
        inArray(repositoryIntegrations.status, ["active", "error"]),
      ),
    )
    .orderBy(asc(repositoryIntegrations.id));
  return rows.map((r) => r.id);
}

/** The project's credentials for `provider` with the decrypted token, or null when none are set. */
export async function readTaskTracker(
  tx: TenantTransaction,
  keyring: Keyring,
  projectId: string,
  provider: TaskTrackerProvider,
): Promise<(TaskTracker & { token: Secret }) | null> {
  const [row] = await tx
    .select({
      ...columns,
      id: taskTrackers.id,
      keyId: taskTrackers.tokenKeyId,
      ciphertext: taskTrackers.tokenCiphertext,
    })
    .from(taskTrackers)
    .where(and(eq(taskTrackers.projectId, projectId), eq(taskTrackers.provider, provider)));
  if (!row) return null;
  const { id, keyId, ciphertext, ...tracker } = row;
  return { ...tracker, token: decryptSecret(keyring, { keyId, ciphertext }, tokenContext(id)) };
}

/**
 * Re-encrypts every tracker token and webhook signing secret not on the current key (`make db-rotate-secrets`, as the
 * owner role); returns how many changed. A row changed meanwhile is left for the next run.
 */
export async function rotateTaskTrackerTokens(
  db: Database,
  keyring: Keyring,
  batchSize = 100,
): Promise<number> {
  let rotated = 0;
  for (;;) {
    const rows = await db
      .select({
        id: taskTrackers.id,
        keyId: taskTrackers.tokenKeyId,
        ciphertext: taskTrackers.tokenCiphertext,
      })
      .from(taskTrackers)
      .where(ne(taskTrackers.tokenKeyId, keyring.currentKeyId))
      .orderBy(asc(taskTrackers.id))
      .limit(batchSize);
    if (rows.length === 0) break;
    for (const row of rows) {
      const next = reencryptSecret(keyring, row, tokenContext(row.id));
      const updated = await db
        .update(taskTrackers)
        .set({ tokenKeyId: next.keyId, tokenCiphertext: next.ciphertext, updatedAt: new Date() })
        .where(and(eq(taskTrackers.id, row.id), eq(taskTrackers.tokenKeyId, row.keyId)))
        .returning({ id: taskTrackers.id });
      rotated += updated.length;
    }
  }
  return rotated + (await rotateTaskTrackerWebhookSecrets(db, keyring, batchSize));
}

/** The webhook signing secrets' half of `rotateTaskTrackerTokens`. */
async function rotateTaskTrackerWebhookSecrets(
  db: Database,
  keyring: Keyring,
  batchSize: number,
): Promise<number> {
  let rotated = 0;
  for (;;) {
    const rows = await db
      .select({
        id: taskTrackers.id,
        keyId: taskTrackers.webhookSecretKeyId,
        ciphertext: taskTrackers.webhookSecretCiphertext,
      })
      .from(taskTrackers)
      .where(ne(taskTrackers.webhookSecretKeyId, keyring.currentKeyId))
      .orderBy(asc(taskTrackers.id))
      .limit(batchSize);
    if (rows.length === 0) return rotated;
    for (const row of rows) {
      const keyId = row.keyId as string;
      const next = reencryptSecret(
        keyring,
        { keyId, ciphertext: row.ciphertext as Buffer },
        webhookContext(row.id),
      );
      const updated = await db
        .update(taskTrackers)
        .set({ webhookSecretKeyId: next.keyId, webhookSecretCiphertext: next.ciphertext })
        .where(and(eq(taskTrackers.id, row.id), eq(taskTrackers.webhookSecretKeyId, keyId)))
        .returning({ id: taskTrackers.id });
      rotated += updated.length;
    }
  }
}
