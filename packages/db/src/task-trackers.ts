// Linear and Jira credentials of a project (T-124, FR-13.1; OQ-188). A project manager sets one per provider; its
// token is encrypted on the row (NFR-7) and only ever leaves as a `Secret`. Setting, replacing and removing are
// audited (OQ-030), never with the token. The sync reads the credentials of the repository's project when its
// `.project-sync.yaml` names `tasks.source: linear` or `jira`.
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { decryptSecret, encryptSecret, type Keyring, reencryptSecret, type Secret } from "./crypto.js";
import { taskTrackers } from "./schema/task-trackers.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

export type TaskTrackerProvider = "linear" | "jira";

export interface TaskTracker {
  projectId: string;
  provider: TaskTrackerProvider;
  site: string | null;
  email: string | null;
  updatedAt: Date;
}

const columns = {
  projectId: taskTrackers.projectId,
  provider: sql<TaskTrackerProvider>`${taskTrackers.provider}`,
  site: taskTrackers.site,
  email: taskTrackers.email,
  updatedAt: taskTrackers.updatedAt,
};

/** Associated data: a ciphertext only decrypts on the row it was written for (NFR-7). */
const tokenContext = (id: string) => `task_tracker_token:${id}`;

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
 * Re-encrypts every tracker token not on the current key (`make db-rotate-secrets`, as the owner role); returns how
 * many changed. A row changed meanwhile is left for the next run.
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
    if (rows.length === 0) return rotated;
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
}
