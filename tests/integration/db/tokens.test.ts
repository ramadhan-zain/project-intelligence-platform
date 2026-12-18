// Integration secrets (encrypted) and integration / API tokens (hashed) (T-027, NFR-7, NFR-8, AC-29, OQ-046)
// against real PostgreSQL (make test-integration). Tenants are seeded as the owner; rows are written as the app role.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  apiTokens,
  createApiToken,
  createDatabase,
  createIntegrationToken,
  integrationTokens,
  Keyring,
  readIntegrationSecret,
  resolveApiToken,
  resolveIntegrationToken,
  revokeApiToken,
  revokeIntegrationToken,
  rotateIntegrationSecrets,
  storeIntegrationSecret,
  type TenantTransaction,
} from "@pip/db";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const CREDENTIAL_TABLES = ["integration_secrets", "integration_tokens", "api_tokens"] as const;

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const ownerDb = createDatabase(postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} }));
const app = createDatabase(postgres(TEST_APP_URL, { max: 1 }));

const pgError = (pattern: RegExp) =>
  expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(pattern) }) });

interface Tenant {
  org: string;
  user: string;
  project: string;
  /** Two integrations of `project`, one repository each. */
  integrations: [string, string];
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = {
    org: randomUUID(),
    user: randomUUID(),
    project: randomUUID(),
    integrations: [randomUUID(), randomUUID()],
  };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status) values (${t.org}, ${t.user}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name) values (${t.project}, ${t.org}, ${label})`;
  for (const integration of t.integrations) {
    const repository = randomUUID();
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repository}, ${t.org}, ${t.project}, 'github', ${repository}, 'https://github.com/x/y', 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${integration}, ${t.org}, ${t.project}, ${repository}, 'markdown', '1.0.0')`;
  }
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("tokens-a");
  b = await seedTenant("tokens-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  for (const table of [
    ...CREDENTIAL_TABLES,
    "audit_log",
    "repository_integrations",
    "repositories",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await ownerDb.sql.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);

const newKey = () => randomBytes(32).toString("hex");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Every column of the row as text, to prove a plaintext appears nowhere in it. */
async function rowText(table: string, id: string): Promise<string> {
  const [row] = await owner`select row_to_json(t)::text as text from ${owner(table)} t where id = ${id}`;
  if (!row) throw new Error(`no ${table} row ${id}`);
  return row.text as string;
}

describe("integration secrets are encrypted at rest (NFR-8, AC-29)", () => {
  const keyring = new Keyring(newKey());
  const VALUE = "whsec_9f2c1d-plaintext-marker";

  it("stores ciphertext only and reads back the plaintext", async () => {
    const ref = {
      organizationId: a.org,
      projectId: a.project,
      integrationId: a.integrations[0],
      name: "webhook_secret",
    };
    await as(a, (tx) => storeIntegrationSecret(tx, keyring, ref, VALUE));
    const [row] = await owner`select id, key_id, ciphertext from integration_secrets
      where integration_id = ${ref.integrationId} and name = ${ref.name}`;
    expect(row?.key_id).toBe(keyring.currentKeyId);
    expect(Buffer.from(row?.ciphertext).includes(Buffer.from(VALUE))).toBe(false);
    expect(await rowText("integration_secrets", row?.id)).not.toContain(VALUE);

    const read = await as(a, (tx) => readIntegrationSecret(tx, keyring, ref.integrationId, ref.name));
    expect(read?.reveal()).toBe(VALUE);
    expect(String(read)).toBe("[redacted]");
  });

  it("replaces a value of the same name; an unknown name reads as null", async () => {
    const ref = {
      organizationId: a.org,
      projectId: a.project,
      integrationId: a.integrations[0],
      name: "access_token",
    };
    await as(a, (tx) => storeIntegrationSecret(tx, keyring, ref, "first"));
    await as(a, (tx) => storeIntegrationSecret(tx, keyring, ref, "second"));
    const read = await as(a, (tx) => readIntegrationSecret(tx, keyring, ref.integrationId, ref.name));
    expect(read?.reveal()).toBe("second");
    expect(await as(a, (tx) => readIntegrationSecret(tx, keyring, ref.integrationId, "missing"))).toBeNull();
  });

  it("is invisible to another organization", async () => {
    expect(
      await as(b, (tx) => readIntegrationSecret(tx, keyring, a.integrations[0], "webhook_secret")),
    ).toBeNull();
  });

  it("does not decrypt when copied onto another integration's row (NFR-7)", async () => {
    const ref = {
      organizationId: a.org,
      projectId: a.project,
      integrationId: a.integrations[1],
      name: "webhook_secret",
    };
    await as(a, (tx) => storeIntegrationSecret(tx, keyring, ref, "other"));
    await owner`update integration_secrets s set ciphertext = src.ciphertext
      from integration_secrets src
      where src.integration_id = ${a.integrations[0]} and src.name = 'webhook_secret'
        and s.integration_id = ${a.integrations[1]} and s.name = 'webhook_secret'`;
    await expect(
      as(a, (tx) => readIntegrationSecret(tx, keyring, a.integrations[1], "webhook_secret")),
    ).rejects.toThrow(/altered ciphertext/);
    await owner`delete from integration_secrets where integration_id = ${a.integrations[1]}`;
  });

  it("rotation re-encrypts every organization's secrets under the new key id", async () => {
    const oldKey = newKey();
    const before = new Keyring(oldKey);
    const ref = (t: Tenant) => ({
      organizationId: t.org,
      projectId: t.project,
      integrationId: t.integrations[0],
      name: "webhook_secret",
    });
    await owner`delete from integration_secrets where organization_id = any(${[a.org, b.org]})`;
    await as(a, (tx) => storeIntegrationSecret(tx, before, ref(a), "secret-a"));
    await as(b, (tx) => storeIntegrationSecret(tx, before, ref(b), "secret-b"));

    const newOnlyKey = newKey();
    const rotating = new Keyring(newOnlyKey, [oldKey]);
    expect(await rotateIntegrationSecrets(ownerDb.db, rotating)).toBeGreaterThanOrEqual(2);
    expect(await rotateIntegrationSecrets(ownerDb.db, rotating)).toBe(0);

    const ids =
      await owner`select distinct key_id from integration_secrets where organization_id = any(${[a.org, b.org]})`;
    expect(ids.map((r) => r.key_id)).toEqual([rotating.currentKeyId]);

    const after = new Keyring(newOnlyKey);
    expect(
      (await as(a, (tx) => readIntegrationSecret(tx, after, a.integrations[0], "webhook_secret")))?.reveal(),
    ).toBe("secret-a");
    expect(
      (await as(b, (tx) => readIntegrationSecret(tx, after, b.integrations[0], "webhook_secret")))?.reveal(),
    ).toBe("secret-b");
  });
});

describe("integration tokens: shown once, stored as a hash, scoped to one integration (OQ-021, NFR-7)", () => {
  const issue = (t: Tenant, i: 0 | 1 = 0) =>
    as(t, (tx) =>
      createIntegrationToken(tx, {
        organizationId: t.org,
        projectId: t.project,
        integrationId: t.integrations[i],
      }),
    );

  it("returns the plaintext once; the row holds only its SHA-256 and a hint", async () => {
    const { token, record } = await issue(a);
    const value = token.reveal();
    expect(value).toMatch(/^pip_it_/);
    expect(record).not.toHaveProperty("tokenHash");
    expect(record.createdBy).toBe(a.user);
    expect(record.hint).toBe(`pip_it_…${value.slice(-4)}`);

    const [row] = await owner`select token_hash from integration_tokens where id = ${record.id}`;
    expect(row?.token_hash).toBe(sha256(value));
    expect(await rowText("integration_tokens", record.id)).not.toContain(value.slice("pip_it_".length));
    expect(JSON.stringify({ token, record })).not.toContain(value);
  });

  it("resolves by hash before any tenant context, to its own integration only", async () => {
    const first = await issue(a, 0);
    const second = await issue(a, 1);
    expect(await resolveIntegrationToken(app.db, first.token.reveal())).toEqual({
      tokenId: first.record.id,
      organizationId: a.org,
      projectId: a.project,
      integrationId: a.integrations[0],
    });
    expect((await resolveIntegrationToken(app.db, second.token.reveal()))?.integrationId).toBe(
      a.integrations[1],
    );
  });

  it("refuses unknown, malformed and wrong-kind tokens", async () => {
    const { token } = await as(a, (tx) =>
      createApiToken(tx, { organizationId: a.org, userId: a.user, name: "agent", scopes: ["read"] }),
    );
    expect(await resolveIntegrationToken(app.db, token.reveal())).toBeNull();
    expect(
      await resolveIntegrationToken(app.db, `pip_it_${randomBytes(32).toString("base64url")}`),
    ).toBeNull();
    expect(await resolveIntegrationToken(app.db, "pip_it_' or 1=1 --")).toBeNull();
    expect(await resolveIntegrationToken(app.db, "")).toBeNull();
  });

  it("is refused on the very next lookup once revoked; only its organization can revoke it", async () => {
    const { token, record } = await issue(a);
    expect(await as(b, (tx) => revokeIntegrationToken(tx, record.id))).toBe(false);
    expect(await resolveIntegrationToken(app.db, token.reveal())).not.toBeNull();
    expect(await as(a, (tx) => revokeIntegrationToken(tx, record.id))).toBe(true);
    expect(await resolveIntegrationToken(app.db, token.reveal())).toBeNull();
    expect(await as(a, (tx) => revokeIntegrationToken(tx, record.id))).toBe(false);
  });

  it("cannot be read without a tenant context, nor have its hash or scope changed by the app role", async () => {
    const { record } = await issue(a);
    expect(await app.db.select().from(integrationTokens).where(eq(integrationTokens.id, record.id))).toEqual(
      [],
    );
    await expect(
      as(a, (tx) =>
        tx
          .update(integrationTokens)
          .set({ tokenHash: "0".repeat(64) })
          .where(eq(integrationTokens.id, record.id)),
      ),
    ).rejects.toEqual(pgError(/permission denied/));
    await expect(
      as(a, (tx) =>
        tx
          .update(integrationTokens)
          .set({ integrationId: a.integrations[1] })
          .where(eq(integrationTokens.id, record.id)),
      ),
    ).rejects.toEqual(pgError(/permission denied/));
  });

  it("the lookup function never returns the hash", async () => {
    const { token } = await issue(a);
    const rows = await app.db.execute(
      sql`select * from app.resolve_integration_token(${sha256(token.reveal())})`,
    );
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      "integration_id",
      "organization_id",
      "project_id",
      "token_id",
    ]);
  });
});

describe("API tokens: one user in one organization (OQ-020, NFR-17)", () => {
  const issue = (t: Tenant, extra: { expiresAt?: Date; scopes?: ("read" | "write")[] } = {}) =>
    as(t, (tx) =>
      createApiToken(tx, {
        organizationId: t.org,
        userId: t.user,
        name: "my agent",
        scopes: ["read", "write"],
        ...extra,
      }),
    );

  it("returns the plaintext once, stores its hash and resolves to the user, organization and scopes", async () => {
    const { token, record } = await issue(a);
    const value = token.reveal();
    expect(value).toMatch(/^pip_pat_/);
    expect(record).not.toHaveProperty("tokenHash");
    const [row] = await owner`select token_hash from api_tokens where id = ${record.id}`;
    expect(row?.token_hash).toBe(sha256(value));
    expect(await rowText("api_tokens", record.id)).not.toContain(value.slice("pip_pat_".length));
    expect(await resolveApiToken(app.db, value)).toEqual({
      tokenId: record.id,
      organizationId: a.org,
      userId: a.user,
      scopes: ["read", "write"],
    });
  });

  it("is refused once revoked or expired", async () => {
    const revoked = await issue(a);
    await as(a, (tx) => revokeApiToken(tx, revoked.record.id));
    expect(await resolveApiToken(app.db, revoked.token.reveal())).toBeNull();
    const expired = await issue(a, { expiresAt: new Date(Date.now() - 1000) });
    expect(await resolveApiToken(app.db, expired.token.reveal())).toBeNull();
  });

  it("stops working while its user's membership is suspended", async () => {
    const { token } = await issue(b);
    await owner`update organization_members set status = 'suspended' where organization_id = ${b.org} and user_id = ${b.user}`;
    try {
      expect(await resolveApiToken(app.db, token.reveal())).toBeNull();
    } finally {
      await owner`update organization_members set status = 'active' where organization_id = ${b.org} and user_id = ${b.user}`;
    }
    expect(await resolveApiToken(app.db, token.reveal())).not.toBeNull();
  });

  it("needs a membership in its organization, and known scopes", async () => {
    await expect(
      as(a, (tx) =>
        createApiToken(tx, { organizationId: a.org, userId: b.user, name: "x", scopes: ["read"] }),
      ),
    ).rejects.toEqual(pgError(/api_tokens_member_fk/));
    await expect(issue(a, { scopes: [] })).rejects.toEqual(pgError(/api_tokens_scopes_check/));
    await expect(
      as(a, (tx) =>
        tx.execute(sql`update api_tokens set scopes = array['admin'] where organization_id = ${a.org}`),
      ),
    ).rejects.toEqual(pgError(/permission denied/));
  });

  it("can be renamed by the app role, but not given another hash", async () => {
    const { record } = await issue(a);
    await as(a, (tx) => tx.update(apiTokens).set({ name: "renamed" }).where(eq(apiTokens.id, record.id)));
    await expect(
      as(a, (tx) =>
        tx
          .update(apiTokens)
          .set({ tokenHash: "0".repeat(64) })
          .where(eq(apiTokens.id, record.id)),
      ),
    ).rejects.toEqual(pgError(/permission denied/));
  });
});
