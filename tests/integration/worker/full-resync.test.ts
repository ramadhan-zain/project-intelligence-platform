// Full resynchronization, sync runs and adapter version (T-054, FR-3.17–FR-3.19; OQ-130–OQ-134) against real
// PostgreSQL (make test-integration). `repo-a` is copied to a scratch folder with one ADR and one unparseable task
// entry added, synchronized once, then changed on disk between full resyncs: what is gone from the source is marked
// (a task cancelled, a document and a decision given `source_removed_at`), never deleted, and comes back when its
// file does. Each run is stored with its counts and diagnostics; a failed job is stored as a failed run.
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILT_IN_ADAPTER_VERSION } from "@pip/contracts";
import { createDatabase, getSyncTarget, type TenantContext, withTenant } from "@pip/db";
import type { JobContext } from "@pip/worker/runtime";
import {
  createSyncJobHandler,
  folderReader,
  recordFailedSync,
  runFullResync,
  runInitialSync,
  type SyncJobData,
  type SyncReport,
} from "@pip/worker/sync";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

const org = randomUUID();
const project = randomUUID();
const repo = randomUUID();
const integration = randomUUID();
const tenant: TenantContext = { orgId: org, userId: null };

const fixtures = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));
const ADR_PATH = "docs/adr/0001-record-architecture-decisions.md";
const ADR = `# 1. Record architecture decisions

Status: Accepted

## Context

Decisions get lost in chat threads.

## Decision

We record each architecture decision as a Markdown file in docs/adr.
`;
// An entry with an id and no title: the adapter refuses it (`missing_title`), so it is an unparseable entry.
const BROKEN_ENTRY = "\n## TASK-6\n\nStatus: pending\n";

let scratch: string;
let folder: string;
let backlog: string;
let requirements: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "pip-full-resync-"));
  folder = join(scratch, "repo-a");
  await cp(join(fixtures, "repo-a"), folder, { recursive: true });
  await mkdir(join(folder, "docs", "adr"));
  await writeFile(join(folder, ADR_PATH), ADR);
  backlog = `${await readFile(join(folder, "BACKLOG.md"), "utf8")}${BROKEN_ENTRY}`;
  await writeFile(join(folder, "BACKLOG.md"), backlog);
  requirements = await readFile(join(folder, "docs", "requirements.md"), "utf8");

  await owner`insert into organizations (id, name, slug) values (${org}, 'full resync', ${`full-resync-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'full resync')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repo}, ${org}, ${project}, 'github', 'example/repo-a', 'https://github.com/example/repo-a', 'main')`;
  // An older adapter version than the worker's: a sync records the one that ran (OQ-134).
  await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${integration}, ${org}, ${project}, ${repo}, 'markdown', '0.9.0')`;
});

afterAll(async () => {
  for (const table of [
    "sync_runs",
    "technical_decisions",
    "document_versions",
    "documents",
    "sync_conflicts",
    "task_versions",
    "tasks",
    "sync_results",
    "dead_letter_events",
    "project_events",
    "repository_integrations",
    "repositories",
    "projects",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
  await rm(scratch, { recursive: true, force: true });
});

/** A fresh reader each time: the folder reader keeps the tree it read first. */
const reader = () => folderReader(folder, { committedAt: new Date().toISOString() });

function sync(kind: "initial" | "full"): Promise<SyncReport> {
  return withTenant(app.db, tenant, async (tx) => {
    const target = await getSyncTarget(tx, integration);
    if (!target) throw new Error("integration not found");
    return kind === "full" ? runFullResync(tx, target, reader()) : runInitialSync(tx, target, reader());
  });
}

const count = async (table: string) => {
  const [row] = await owner`select count(*)::int as n from ${owner(table)} where organization_id = ${org}`;
  return row?.n ?? 0;
};
const task = async (externalId: string) =>
  (
    await owner`select status from tasks where integration_id = ${integration} and external_id = ${externalId}`
  )[0];
const document = async (path: string) =>
  (
    await owner`select id, version, source_removed_at from documents
      where integration_id = ${integration} and external_id = ${path}`
  )[0];
const decision = async () =>
  (
    await owner`select source_removed_at, updated_at from technical_decisions
      where integration_id = ${integration} and external_id = ${ADR_PATH}`
  )[0];
const runs = () =>
  owner`select kind, result, commit_sha, adapter_version, counts, diagnostics, task_sources, error
    from sync_runs where integration_id = ${integration} order by finished_at, created_at`;

describe("full resync", () => {
  let initial: SyncReport;

  beforeAll(async () => {
    initial = await sync("initial");
  });

  it("the initial sync is stored as a succeeded run with its diagnostics (OQ-132)", async () => {
    expect(initial.tasks).toMatchObject({ applied: 5, failed: 0 });
    const [run] = await runs();
    expect(run).toMatchObject({
      kind: "initial",
      result: "succeeded",
      commit_sha: initial.commit_sha,
      adapter_version: BUILT_IN_ADAPTER_VERSION,
      error: null,
    });
    expect(run?.counts).toMatchObject({ tasks: { applied: 5 }, documents: { created: 3 } });
  });

  it("diagnostics list unmapped statuses and unparseable entries", async () => {
    const [run] = await runs();
    expect(run?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ area: "tasks", code: "unmapped_status", severity: "warning" }),
        expect.objectContaining({
          area: "tasks",
          code: "missing_title",
          severity: "error",
          external_id: "TASK-6",
          path: "BACKLOG.md",
        }),
      ]),
    );
  });

  it("the integration records the adapter version that ran (FR-3.18, OQ-134)", async () => {
    const [row] = await owner`select adapter_version from repository_integrations where id = ${integration}`;
    expect(row?.adapter_version).toBe(BUILT_IN_ADAPTER_VERSION);
  });

  it("on an unchanged repository reads everything again and changes nothing", async () => {
    const before = {
      taskVersions: await count("task_versions"),
      documentVersions: await count("document_versions"),
      decision: await decision(),
    };
    const report = await sync("full");
    expect(report.kind).toBe("full");
    expect(report.documents).toEqual({ created: 0, updated: 0, unchanged: 3 });
    expect(report.decisions).toEqual({ created: 0, updated: 0, unchanged: 1 });
    expect(report.removed).toEqual({ tasks: 0, documents: 0, decisions: 0 });
    expect(report.restored).toEqual({ documents: 0, decisions: 0 });
    expect(await count("task_versions")).toBe(before.taskVersions);
    expect(await count("document_versions")).toBe(before.documentVersions);
    expect((await decision())?.updated_at).toEqual(before.decision?.updated_at);
  });

  describe("after a task, a document and a decision are removed at the source", () => {
    let report: SyncReport;
    let requirementsDoc: Awaited<ReturnType<typeof document>>;
    let versionsBefore: number;

    beforeAll(async () => {
      requirementsDoc = await document("docs/requirements.md");
      versionsBefore = await count("task_versions");
      await writeFile(join(folder, "BACKLOG.md"), backlog.replace(/## TASK-3 [\s\S]*?(?=## TASK-4)/, ""));
      await rm(join(folder, "docs", "requirements.md"));
      await rm(join(folder, ADR_PATH));
      report = await sync("full");
    });

    it("reports what it marked", () => {
      expect(report.removed).toEqual({ tasks: 1, documents: 1, decisions: 1 });
    });

    it("cancels the removed task through a `task.deleted` event and keeps its history", async () => {
      expect(await task("TASK-3")).toMatchObject({ status: "cancelled" });
      expect(await count("task_versions")).toBe(versionsBefore + 1);
      const events = await owner`select e.event_type, r.result from project_events e
        join sync_results r on r.event_id = e.id
        where e.integration_id = ${integration} and e.entity_external_id = 'TASK-3' order by e.created_at`;
      expect(events.at(-1)).toEqual({ event_type: "task.deleted", result: "applied" });
    });

    it("leaves the other tasks, and the entry it could not parse, alone", async () => {
      for (const id of ["TASK-1", "TASK-2", "TASK-4", "TASK-5"]) {
        expect((await task(id))?.status).not.toBe("cancelled");
      }
      expect(await task("TASK-6")).toBeUndefined();
    });

    it("marks the document and the decision, deleting neither", async () => {
      const doc = await document("docs/requirements.md");
      expect(doc?.id).toBe(requirementsDoc?.id);
      expect(doc?.version).toBe(requirementsDoc?.version);
      expect(doc?.source_removed_at).toBeInstanceOf(Date);
      expect((await document("CLAUDE.md"))?.source_removed_at).toBeNull();
      expect((await decision())?.source_removed_at).toBeInstanceOf(Date);
    });

    it("stores the run with what it removed", async () => {
      const last = (await runs()).at(-1);
      expect(last).toMatchObject({ kind: "full", result: "succeeded", commit_sha: report.commit_sha });
      expect(last?.counts).toMatchObject({ removed: { tasks: 1, documents: 1, decisions: 1 } });
    });

    it("is idempotent: a second full resync of the same tree marks nothing again", async () => {
      const again = await sync("full");
      expect(again.removed).toEqual({ tasks: 0, documents: 0, decisions: 0 });
      expect(again.tasks.duplicate).toBeGreaterThan(0);
      expect(again.tasks.applied).toBe(0);
    });

    it("a task file that cannot be read removes no task", async () => {
      await rm(join(folder, "BACKLOG.md"));
      try {
        const missing = await sync("full");
        expect(missing.removed?.tasks).toBe(0);
        expect(missing.diagnostics).toContainEqual(
          expect.objectContaining({ area: "tasks", code: "source_not_found", severity: "error" }),
        );
        expect((await task("TASK-1"))?.status).not.toBe("cancelled");
      } finally {
        await writeFile(join(folder, "BACKLOG.md"), backlog.replace(/## TASK-3 [\s\S]*?(?=## TASK-4)/, ""));
      }
    });

    it("clears the mark when the file comes back", async () => {
      await writeFile(join(folder, "docs", "requirements.md"), requirements);
      await writeFile(join(folder, ADR_PATH), ADR);
      const back = await sync("full");
      expect(back.restored).toEqual({ documents: 1, decisions: 1 });
      expect((await document("docs/requirements.md"))?.source_removed_at).toBeNull();
      expect((await decision())?.source_removed_at).toBeNull();
    });
  });
});

describe("sync job handler and failed runs", () => {
  const job = (data: Partial<SyncJobData>) =>
    ({
      data: { organization_id: org, integration_id: integration, ...data },
      processedOn: Date.now(),
    }) as JobContext<SyncJobData>["job"];

  it("runs a full resync for a `full` job", async () => {
    const report = (await withTenant(app.db, tenant, (tx) =>
      createSyncJobHandler(reader, () => {})({
        job: job({ kind: "full" }),
        tenant,
        tx,
      } as unknown as JobContext<SyncJobData>),
    )) as SyncReport;
    expect(report.kind).toBe("full");
    expect((await runs()).at(-1)).toMatchObject({ kind: "full", result: "succeeded" });
  });

  it("a job that failed for good is stored as a failed run and sets the integration to `error`", async () => {
    await withTenant(app.db, tenant, (tx) =>
      recordFailedSync({
        job: job({ kind: "full" }),
        tenant,
        tx,
        error: "JobRefusedError: job refused: no repository reader for provider github",
      }),
    );
    expect((await runs()).at(-1)).toMatchObject({
      kind: "full",
      result: "failed",
      commit_sha: null,
      error: "JobRefusedError: job refused: no repository reader for provider github",
    });
    const [row] = await owner`select i.status, r.integration_status from repository_integrations i
      join repositories r on r.id = i.repository_id where i.id = ${integration}`;
    expect(row).toEqual({ status: "error", integration_status: "error" });
  });

  it("the next succeeded run sets it active again (OQ-125)", async () => {
    await sync("full");
    const [row] = await owner`select i.status, r.integration_status from repository_integrations i
      join repositories r on r.id = i.repository_id where i.id = ${integration}`;
    expect(row).toEqual({ status: "active", integration_status: "active" });
  });

  it("records nothing for a job of an unknown kind or integration", async () => {
    const before = await count("sync_runs");
    await withTenant(app.db, tenant, async (tx) => {
      await recordFailedSync({ job: job({ kind: "weekly" as "full" }), tenant, tx, error: "x" });
      await recordFailedSync({
        job: job({ kind: "full", integration_id: randomUUID() }),
        tenant,
        tx,
        error: "x",
      });
    });
    expect(await count("sync_runs")).toBe(before);
  });
});
