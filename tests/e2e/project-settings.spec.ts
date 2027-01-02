// Project and repository screens (T-072, T-122, T-125, T-127, FR-1.3, FR-1.6, FR-3.19, FR-11.7; S-05, S-06, S-07) against
// the dev stack: create a project from the project list, edit it, register two repositories, edit one's default
// branch and remove it, see an integration's health and last errors, and start a full resync that the audit log
// records; add, read and remove a Notion documentation source; set, replace and remove the Linear and Jira
// credentials and a webhook signing secret.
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

// T-125 (FR-11.7, OQ-175): the project's Notion sources in project settings: add one through the dialog (its token
// never shown again), see its status, last read and last error, and remove it with a confirm saying its documents
// stay. The documentation job's outcome is written as the owner role, as the worker would.
test("add a Notion source, see its status and last error, remove it", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const token = `ntn_e2e${randomUUID().replace(/-/g, "")}`;
  const pageId = randomUUID().replace(/-/g, "");
  const databaseId = randomUUID();
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Nina Notion");
  await page.getByLabel("E-mail").fill(`notion-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Notion ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill(`Handbook ${id}`);
  await create.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible();

  await page.getByRole("link", { name: "Documentation" }).click();
  await expect(page.getByText("No documentation sources yet.")).toBeVisible();
  await page.getByRole("button", { name: "Add source" }).click();
  const add = page.getByRole("dialog", { name: "Add Notion source" });
  await add.getByLabel("Name").fill("Acme handbook");
  await add.getByLabel("Integration token").fill(token);
  // A pasted page link and a dashed database id both name their Notion id.
  await add.getByLabel("Pages").fill(`https://www.notion.so/acme/Handbook-${pageId}`);
  await add.getByLabel("Databases").fill(databaseId);
  await add.getByLabel("Categories").fill("not-an-id architecture");
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(add.getByText(/Write each category as an id/)).toBeVisible();
  await add.getByLabel("Categories").fill(`${pageId} architecture`);
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(add).toBeHidden();

  const row = page.getByRole("row", { name: /Acme handbook/ });
  await expect(row.getByText("1 page, 1 database")).toBeVisible();
  await expect(row.getByText("Not read yet")).toBeVisible();
  await expect(row.getByText("Never")).toBeVisible();
  expect(await page.content()).not.toContain(token);

  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to record a failed read as the worker would");
  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    const [source] =
      await sql`select id, configuration from documentation_sources where name = 'Acme handbook'
      and project_id in (select id from projects where name = ${`Handbook ${id}`})`;
    expect(source?.configuration).toMatchObject({
      pages: [pageId],
      databases: [databaseId.replace(/-/g, "")],
      categories: { [pageId]: "architecture" },
    });
    await sql`update documentation_sources set status = 'error', last_synced_at = now() - interval '5 minutes',
      last_error = 'Notion /pages/x: HTTP 404' where id = ${source?.id}`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  await page.reload();
  await expect(row.getByText("Error", { exact: true })).toBeVisible();
  await expect(row.getByText("Notion /pages/x: HTTP 404")).toBeVisible();
  await expect(row.getByText("Never")).toHaveCount(0);

  await row.getByRole("button", { name: "Remove" }).click();
  const remove = page.getByRole("dialog", { name: "Remove Acme handbook?" });
  await expect(remove.getByText(/documents it made stay in the project/)).toBeVisible();
  await remove.getByRole("button", { name: "Remove source" }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByText("No documentation sources yet.")).toBeVisible();
});

// T-127 (FR-13.1, OQ-188): the project's Linear and Jira credentials in project settings: set them through the
// dialog (the token never shown again), see Jira's site and email and when they changed, replace and remove them
// with a confirm saying the tasks stay and the next sync reports them missing; set a webhook signing secret (T-128).
test("set, replace and remove Linear and Jira credentials", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const linearKey = `lin_api_e2e${randomUUID().replace(/-/g, "")}`;
  const jiraToken = `ATATTe2e${randomUUID().replace(/-/g, "")}`;
  const hookSecret = `lin_wh_e2e${randomUUID().replace(/-/g, "")}`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Tara Tracker");
  await page.getByLabel("E-mail").fill(`trackers-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Trackers ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill(`Tracked ${id}`);
  await create.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible();

  await page.getByRole("link", { name: "Task trackers" }).click();
  const linear = page.getByRole("row", { name: /^Linear/ });
  const jira = page.getByRole("row", { name: /^Jira/ });
  await expect(linear.getByText("Not set")).toBeVisible();
  await expect(jira.getByText("Not set")).toBeVisible();

  await linear.getByRole("button", { name: "Set credentials" }).click();
  const setLinear = page.getByRole("dialog", { name: "Set Linear credentials" });
  await expect(setLinear.getByLabel("Site")).toHaveCount(0);
  await setLinear.getByLabel("API key").fill(linearKey);
  await setLinear.getByRole("button", { name: "Save credentials" }).click();
  await expect(setLinear).toBeHidden();
  await expect(linear.getByText("Set", { exact: true })).toBeVisible();
  await expect(linear.getByText("Never")).toHaveCount(0);

  await jira.getByRole("button", { name: "Set credentials" }).click();
  const setJira = page.getByRole("dialog", { name: "Set Jira credentials" });
  await setJira.getByLabel("Site").fill("https://acme.atlassian.net/");
  await setJira.getByLabel("Account email").fill("bot@acme.test");
  await setJira.getByLabel("API token").fill(jiraToken);
  await setJira.getByRole("button", { name: "Save credentials" }).click();
  await expect(setJira).toBeHidden();
  await expect(jira.getByText("https://acme.atlassian.net", { exact: true })).toBeVisible();
  await expect(jira.getByText("bot@acme.test")).toBeVisible();

  // Replacing names the same tracker; the email changes, the token is written again.
  await jira.getByRole("button", { name: "Replace" }).click();
  const replace = page.getByRole("dialog", { name: "Replace Jira credentials" });
  await replace.getByLabel("Site").fill("https://acme.atlassian.net");
  await replace.getByLabel("Account email").fill("ops@acme.test");
  await replace.getByLabel("API token").fill(`${jiraToken}2`);
  await replace.getByRole("button", { name: "Save credentials" }).click();
  await expect(replace).toBeHidden();
  await expect(jira.getByText("ops@acme.test")).toBeVisible();

  // The webhook: its URL names this project; the signing secret is written once.
  await expect(linear.getByText("Off")).toBeVisible();
  await linear.getByRole("button", { name: "Webhook" }).click();
  const hook = page.getByRole("dialog", { name: "Linear webhook" });
  await expect(hook.getByLabel("Webhook URL")).toHaveValue(/\/api\/webhooks\/linear\/[0-9a-f-]{36}$/);
  await hook.getByLabel("Signing secret").fill(hookSecret);
  await hook.getByRole("button", { name: "Save secret" }).click();
  await expect(hook).toBeHidden();
  await expect(linear.getByText("On", { exact: true })).toBeVisible();

  const content = await page.content();
  for (const secret of [linearKey, jiraToken, hookSecret]) expect(content).not.toContain(secret);

  await linear.getByRole("button", { name: "Remove" }).click();
  const remove = page.getByRole("dialog", { name: "Remove the Linear credentials?" });
  await expect(remove.getByText(/tasks already read stay/)).toBeVisible();
  await expect(remove.getByText(/reports the credentials missing/)).toBeVisible();
  await remove.getByRole("button", { name: "Remove credentials" }).click();
  await expect(remove).toBeHidden();
  await expect(linear.getByText("Not set")).toBeVisible();
  await expect(jira.getByText("Set", { exact: true })).toBeVisible();
});

// T-129 (FR-6.2, OQ-098, OQ-191): the project's risk thresholds in project settings, shown with their defaults; the
// PM overview and the management view judge by the saved values; emptying a field returns it to its default.
test("change the risk thresholds; the PM overview and management view use them", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Rita Risk");
  await page.getByLabel("E-mail").fill(`thresholds-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Thresholds ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", {
      data: { organization_id: session.memberships[0].organization.id, name: `Gauged ${id}` },
    })
  ).json();
  const base = `/${slug}/p/${project.id}`;

  await page.goto(`${base}/settings`);
  const blocked = page.getByLabel("Blocked for more than (days)");
  const pending = page.getByLabel("Approval pending for more than (days)");
  await expect(blocked).toHaveValue("");
  await expect(blocked).toHaveAttribute("placeholder", "3");
  await expect(page.getByText("Default 3. Leave empty to use the default.")).toBeVisible();
  await expect(pending).toHaveValue("");
  await expect(page.getByText("Default 5. Leave empty to use the default.")).toBeVisible();

  await blocked.fill("7");
  await pending.fill("10");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(blocked).toHaveValue("7");
  await expect(pending).toHaveValue("10");

  await page.goto(`${base}/overview`);
  const risks = page.getByRole("region", { name: "Delivery risks" });
  await risks.getByText("How risks are found").click();
  await expect(risks.getByText(/Thresholds: blocked 7 days, approval pending 10 days/)).toBeVisible();

  await page.goto(`/${slug}/management`);
  const row = page
    .getByRole("table", { name: "Projects" })
    .locator("tbody tr")
    .filter({ hasText: `Gauged ${id}` });
  await row.getByRole("button", { name: /On track/ }).click();
  const panel = page.getByRole("region", { name: `How the health of Gauged ${id} is found` });
  await expect(panel.getByText(/blocked for more than 7 days/)).toBeVisible();
  await expect(panel.getByText(/approval pending for more than 10 days/)).toBeVisible();

  // Emptying a field returns that threshold to its default.
  await page.goto(`${base}/settings`);
  await blocked.fill("");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.goto(`${base}/overview`);
  await risks.getByText("How risks are found").click();
  await expect(risks.getByText(/Thresholds: blocked 3 days, approval pending 10 days/)).toBeVisible();
});
