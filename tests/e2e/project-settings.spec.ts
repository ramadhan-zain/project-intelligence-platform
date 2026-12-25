// Project and repository screens (T-072, T-122, FR-1.3, FR-1.6, FR-3.19; S-05, S-06, S-07) against the dev stack:
// create a project from the project list, edit it, register two repositories, edit one's default branch and remove
// it, see an integration's health and last errors, and start a full resync that the audit log records.
// Integrations are connected by the GitHub App (T-040), so this test writes one with a failed run as the owner role
// (`make test-e2e` loads infra/.env).
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

test("create a project, register two repositories, see health and resync", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Rhea Repos");
  await page.getByLabel("E-mail").fill(`repos-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Repos ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  // S-05: create through the dialog; its settings open.
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill(`Atlas ${id}`);
  await create.getByLabel("Description").fill("Two repositories, one project");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible();

  // S-06: edit the status; the owner may manage the project.
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(`Atlas ${id}`);
  await page.getByLabel("Status").selectOption("active");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  // S-07: two repositories on one project (AC-1), one as owner/name, one as a pasted URL.
  await page.getByRole("link", { name: "Repositories" }).click();
  await expect(page.getByText("No repositories yet.")).toBeVisible();
  for (const repo of [`acme-${id}/web`, `https://github.com/acme-${id}/api.git`]) {
    await page.getByRole("button", { name: "Register repository" }).click();
    const dialog = page.getByRole("dialog", { name: "Register repository" });
    await dialog.getByLabel("Repository").fill(repo);
    await dialog.getByRole("button", { name: "Register" }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.getByRole("link", { name: `acme-${id}/web` })).toBeVisible();
  await expect(page.getByRole("link", { name: `acme-${id}/api` })).toBeVisible();
  await expect(page.getByText("Sync starts when the GitHub integration is connected.")).toHaveCount(2);

  // T-122: edit a default branch, then remove a repository; the confirm says what happens to synced records.
  const apiRow = page.getByRole("row", { name: new RegExp(`acme-${id}/api`) });
  await apiRow.getByRole("button", { name: "Edit default branch" }).click();
  const edit = page.getByRole("dialog", { name: "Edit default branch" });
  await edit.getByLabel("Default branch").fill("develop");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(apiRow.getByText("develop", { exact: true })).toBeVisible();
  await apiRow.getByRole("button", { name: "Remove" }).click();
  const remove = page.getByRole("dialog", { name: `Remove acme-${id}/api?` });
  await expect(remove.getByText(/stay in the project as read-only history/)).toBeVisible();
  await remove.getByRole("button", { name: "Remove repository" }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByRole("link", { name: `acme-${id}/api` })).toHaveCount(0);

  // No integration yet: the resync says so.
  const web = page.getByRole("row", { name: new RegExp(`acme-${id}/web`) });
  await web.getByRole("button", { name: "Sync status" }).click();
  await expect(page.getByText("No integration yet.")).toBeVisible();
  await page.getByRole("button", { name: "Full resync" }).click();
  await expect(page.getByText(/No integration is connected to this repository yet/)).toBeVisible();

  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to connect an integration with a failed run");
  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    const [repo] = await sql`select id, organization_id, project_id from repositories
      where external_id = ${`acme-${id}/web`}`;
    const [integration] = await sql`insert into repository_integrations
        (organization_id, project_id, repository_id, adapter_type, adapter_version, status)
      values (${repo?.organization_id}, ${repo?.project_id}, ${repo?.id}, 'markdown', '1.0.0', 'error')
      returning id`;
    await sql`insert into sync_runs (organization_id, project_id, repository_id, integration_id, kind, result,
        adapter_version, started_at, finished_at, diagnostics, error)
      values (${repo?.organization_id}, ${repo?.project_id}, ${repo?.id}, ${integration?.id}, 'full', 'failed',
        '1.0.0', now() - interval '2 minutes', now() - interval '1 minute',
        ${sql.json([{ area: "tasks", code: "unparseable_entry", severity: "error", path: "BACKLOG.md", line: 7, message: "Entry without an id" }])},
        'ReaderError: repository not reachable')`;

    // Health and last errors are visible to the project manager (FR-3.19).
    await page.reload();
    await page
      .getByRole("row", { name: new RegExp(`acme-${id}/web`) })
      .getByRole("button", { name: "Sync status" })
      .click();
    const panel = page.getByRole("region", { name: `Sync status of acme-${id}/web` });
    await expect(panel.getByText("down", { exact: true })).toBeVisible();
    await expect(panel.getByText(/integration in error/)).toBeVisible();
    await expect(panel.getByText("ReaderError: repository not reachable", { exact: false })).toBeVisible();
    await expect(panel.getByText("Entry without an id")).toBeVisible();

    // Full resync is queued and audited.
    await panel.getByRole("button", { name: "Full resync" }).click();
    await expect(panel.getByText("Full resync queued for 1 integration(s).")).toBeVisible();
    const audits = await sql`select action, target_id from audit_log
      where organization_id = ${repo?.organization_id} and action = 'integration.sync_requested'`;
    expect(audits.map((a) => a.target_id)).toEqual([integration?.id]);
  } finally {
    await sql.end({ timeout: 5 });
  }
});
