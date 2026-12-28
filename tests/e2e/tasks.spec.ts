// Task board and detail (T-073, FR-5.2, FR-5.12, FR-4.7, AC-9, AC-10, AC-20; S-08, S-09) against the dev stack:
// create platform tasks, filter the list (repository, status, assignee, label, blocked), switch to Kanban with the
// filters kept, drag a platform card to another column and watch a second viewer's board follow over SSE, and see a
// source-owned card refuse the drag with the reason. Task detail shows a source-owned field read-only with why. A
// project manager who signed up with e-mail (no GitHub access) uses every screen. Synchronized tasks arrive through
// adapters, so this test writes one as the owner role (`make test-e2e` loads infra/.env).
import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

async function signUp(page: Page, name: string, email: string, org: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(org);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  return (await (await page.request.get("/api/auth/session")).json()) as {
    user: { id: string };
    memberships: { organization: { id: string; slug: string } }[];
  };
}

async function createTask(request: APIRequestContext, projectId: string, body: Record<string, unknown>) {
  const res = await request.post(`/api/projects/${projectId}/tasks`, { data: body });
  expect(res.status()).toBe(201);
  return (await res.json()) as { id: string };
}

test("board: list filters, Kanban with filters kept, drag a platform card, a second viewer follows", async ({
  page,
  context,
}) => {
  const id = randomUUID().slice(0, 8);
  const session = await signUp(page, "Bea Board", `board-${id}@example.test`, `Board ${id}`);
  const orgId = session.memberships[0]?.organization.id as string;
  const slug = session.memberships[0]?.organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Payments ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;

  // Empty project, then a task through the dialog.
  await page.goto(`${base}/board`);
  await expect(page.getByText("No tasks yet.")).toBeVisible();
  await page.getByRole("button", { name: "New task" }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByLabel("Title").fill(`Retry card ${id}`);
  await dialog.getByLabel("Status").selectOption("todo");
  await dialog.getByLabel("Assignee").selectOption({ label: "Bea Board" });
  await dialog.getByLabel("Labels (comma-separated)").fill("payments");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("link", { name: `Retry card ${id}` })).toBeVisible();

  const blocker = await createTask(page.request, project.id, {
    title: `Ledger fix ${id}`,
    status: "in_progress",
  });
  const blocked = await createTask(page.request, project.id, { title: `Refund ${id}`, status: "todo" });
  await page.request.post(`/api/tasks/${blocked.id}/dependencies`, {
    data: { blocking_task_id: blocker.id },
  });
  await page.reload();
  const rows = page.getByRole("table", { name: "Tasks" }).getByRole("row");
  await expect(rows).toHaveCount(4); // header + 3

  // List filters (AC-9, AC-10): blocked only, status, assignee, label; all in the URL.
  await page.getByLabel("⛔ Blocked only").click();
  await expect(page.getByLabel("⛔ Blocked only")).toBeChecked();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("link", { name: `Refund ${id}` })).toBeVisible();
  await expect(page.getByText("⛔ blocked by 1")).toBeVisible();
  await expect(page).toHaveURL(/blocked=true/);
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await expect(page).not.toHaveURL(/blocked=/);
  await page.getByLabel("Status").selectOption("in_progress");
  await expect(page).toHaveURL(/status=in_progress/);
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("link", { name: `Ledger fix ${id}` })).toBeVisible();
  await page.getByLabel("Status").selectOption("");
  await expect(page).not.toHaveURL(/status=/);
  await page.getByLabel("Assignee", { exact: true }).selectOption("me");
  await expect(page).toHaveURL(/assignee=me/);
  await expect(rows).toHaveCount(2);
  await page.getByLabel("Assignee", { exact: true }).selectOption("");
  await expect(page).not.toHaveURL(/assignee=/);
  await page.getByLabel("Label").fill("payments");
  await expect(page).toHaveURL(/label=payments/);
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("link", { name: `Retry card ${id}` })).toBeVisible();

  // Kanban keeps the filters: one card, in Todo.
  await page.getByRole("link", { name: "Kanban" }).click();
  await expect(page).toHaveURL(/view=kanban.*label=payments|label=payments.*view=kanban/);
  const todo = page.getByRole("region", { name: "todo column" });
  const inProgress = page.getByRole("region", { name: "in progress column" });
  await expect(todo.getByRole("listitem", { name: `Retry card ${id}` })).toBeVisible();
  await expect(inProgress.getByRole("listitem")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/view=kanban/);
  await expect(todo.getByRole("listitem")).toHaveCount(2);

  // A second viewer of the same project.
  const other = await context.newPage();
  await other.goto(`${base}/board?view=kanban`);
  const otherInProgress = other.getByRole("region", { name: "in progress column" });
  await expect(otherInProgress.getByRole("listitem")).toHaveCount(1);

  // Drag a platform card to In progress (FR-5.12); the other board follows over SSE (FR-9.13).
  await todo.getByRole("listitem", { name: `Retry card ${id}` }).dragTo(inProgress);
  await expect(inProgress.getByRole("listitem", { name: `Retry card ${id}` })).toBeVisible();
  await expect(page.getByText(`Moved "Retry card ${id}" to in progress.`)).toBeVisible();
  await expect(otherInProgress.getByRole("listitem", { name: `Retry card ${id}` })).toBeVisible();

  // The keyboard move: pick up with the handle, → to In review, drop.
  const handle = inProgress.getByRole("button", { name: `Move Ledger fix ${id}` });
  await handle.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expect(
    page
      .getByRole("region", { name: "in review column" })
      .getByRole("listitem", { name: `Ledger fix ${id}` }),
  ).toBeVisible();

  // Task detail: edit a platform field and comment.
  await page.getByRole("link", { name: `Refund ${id}` }).click();
  await expect(page.getByRole("heading", { name: `Refund ${id}` })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Dependencies" }).getByText(`Ledger fix ${id}`),
  ).toBeVisible();
  await page.getByRole("region", { name: "Fields" }).getByLabel("Priority").selectOption("high");
  await expect(page.getByText("No Git integration on this project yet")).toBeVisible();
  await page.getByRole("textbox", { name: "Comment" }).fill("Needs the ledger fix first.");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("Needs the ledger fix first.")).toBeVisible();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect(page.getByText("priority: — → high")).toBeVisible();
});

test("source-owned tasks are locked with the reason; a PM without GitHub access uses every screen", async ({
  page,
  browser,
}) => {
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to write a synchronized task");
  const id = randomUUID().slice(0, 8);
  const session = await signUp(page, "Omar Owner", `owner-${id}@example.test`, `Sync ${id}`);
  const orgId = session.memberships[0]?.organization.id as string;
  const slug = session.memberships[0]?.organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Portal ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  await createTask(page.request, project.id, { title: `Platform chore ${id}`, status: "todo" });

  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  const pm = await browser.newContext();
  try {
    const [repo] =
      await sql`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${orgId}, ${project.id}, 'github', ${`acme-${id}/portal-api`},
        ${`https://github.com/acme-${id}/portal-api`}, 'main') returning id`;
    const [integration] =
      await sql`insert into repository_integrations (organization_id, project_id, repository_id,
        adapter_type, adapter_version) values (${orgId}, ${project.id}, ${repo?.id}, 'markdown', '1.0.0')
      returning id`;
    const [synced] =
      await sql`insert into tasks (organization_id, project_id, integration_id, source_type, external_id, title,
        status, original_status, source_path, source_reference)
      values (${orgId}, ${project.id}, ${integration?.id}, 'repository_adapter', 'API-51', ${`Migrate cron ${id}`},
        'todo', 'Ready', 'tasks/API-51.md', 'tasks/API-51.md#API-51')
      returning id`;
    // An agent's implementation summary (T-065), as MCP stores it.
    await sql`insert into implementation_summaries (organization_id, project_id, task_id, summary, digest,
        pull_request_number, created_via)
      values (${orgId}, ${project.id}, ${synced?.id}, 'Moved the cron job onto the queue.', ${`e2e-${id}`}, 12,
        'agent')`;

    // A project manager who signed up with e-mail and password: no GitHub account anywhere (AC-20).
    const pmPage = await pm.newPage();
    const pmSession = await signUp(pmPage, "Pia PM", `pm-${id}@example.test`, `PM own ${id}`);
    await sql`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${pmSession.user.id}, 'member', 'active')`;
    await sql`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${project.id}, ${pmSession.user.id}, 'manager')`;

    // List: the repository filter shows the synchronized task with its source and original status.
    await pmPage.goto(`${base}/board`);
    const rows = pmPage.getByRole("table", { name: "Tasks" }).getByRole("row");
    await expect(rows).toHaveCount(3);
    await pmPage.getByLabel("Repository").selectOption({ label: "portal-api" });
    await expect(rows).toHaveCount(2);
    await expect(pmPage.getByText("⎇ portal-api")).toBeVisible();
    await expect(pmPage.getByText('orig: "Ready"')).toBeVisible();
    await pmPage.getByLabel("Repository").selectOption({ label: "Platform" });
    await expect(pmPage.getByRole("link", { name: `Platform chore ${id}` })).toBeVisible();
    await pmPage.getByLabel("Repository").selectOption("");

    // Kanban: the source-owned card is locked; a drag is refused with the reason.
    await pmPage.getByRole("link", { name: "Kanban" }).click();
    const todo = pmPage.getByRole("region", { name: "todo column" });
    const card = todo.getByRole("listitem", { name: `Migrate cron ${id}` });
    await expect(
      card.getByRole("button", { name: /Can't move Migrate cron .*: Status is owned by portal-api/ }),
    ).toBeVisible();
    await card.dragTo(pmPage.getByRole("region", { name: "in progress column" }));
    await expect(
      pmPage.getByText(/Can't move API-51: Status is owned by portal-api. Change it in tasks\/API-51.md./),
    ).toBeVisible();
    await expect(todo.getByRole("listitem", { name: `Migrate cron ${id}` })).toBeVisible();

    // Detail: status locked with the reason; platform-owned fields stay editable.
    await card.getByRole("link", { name: `Migrate cron ${id}` }).click();
    await expect(pmPage.getByRole("heading", { name: `Migrate cron ${id}` })).toBeVisible();
    const fields = pmPage.getByRole("region", { name: "Fields" });
    await expect(fields.getByRole("img", { name: /^Locked: / }).first()).toBeVisible();
    await expect(fields.getByLabel("Status")).toHaveCount(0);
    await expect(fields.getByLabel("Milestone")).toBeVisible();
    await expect(
      pmPage.getByRole("region", { name: "Provenance" }).getByText("tasks/API-51.md"),
    ).toBeVisible();
    await expect(pmPage.getByRole("form", { name: "Link Git activity" })).toBeVisible();
    const summaries = pmPage.getByRole("region", { name: "Implementation summaries" });
    await expect(summaries.getByText("Moved the cron job onto the queue.")).toBeVisible();
    await expect(summaries.getByText("Agent", { exact: true })).toBeVisible();
    await expect(summaries.getByText("PR #12")).toBeVisible();

    // Every other project screen opens for the PM.
    for (const [path, heading] of [
      ["overview", /./],
      ["docs", "Documents"],
      ["activity", "Activity"],
    ] as const) {
      await pmPage.goto(`${base}/${path}`);
      await expect(pmPage.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    }
  } finally {
    await pm.close();
    await sql.end({ timeout: 5 });
  }
});

test("board follow-ups: Agent only, inline row edits, the task sheet and the Updated-by banner (T-123)", async ({
  page,
  request,
}) => {
  const id = randomUUID().slice(0, 8);
  const session = await signUp(page, "Fay Follow", `follow-${id}@example.test`, `Follow ${id}`);
  const orgId = session.memberships[0]?.organization.id as string;
  const slug = session.memberships[0]?.organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Sheet ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  const person = await createTask(page.request, project.id, { title: `Person task ${id}`, status: "todo" });
  const agentTask = await createTask(page.request, project.id, { title: `Agent task ${id}`, status: "todo" });

  // An agent's change: a write with an API token (BR-012, OQ-050).
  const token = (
    await (
      await page.request.post("/api/tokens", {
        data: { organization_id: orgId, name: "Agent", scopes: ["read", "write"] },
      })
    ).json()
  ).token as string;
  const agentWrite = await request.patch(`/api/tasks/${agentTask.id}`, {
    headers: { authorization: `Bearer ${token}`, "if-match": "1" },
    data: { priority: "low" },
  });
  expect(agentWrite.status()).toBe(200);

  // Agent only: the agent's task alone, the filter in the URL.
  await page.goto(`${base}/board`);
  const rows = page.getByRole("table", { name: "Tasks" }).getByRole("row");
  await expect(rows).toHaveCount(3);
  await page.getByLabel("Agent only").click();
  await expect(page.getByLabel("Agent only")).toBeChecked();
  await expect(page).toHaveURL(/agent=true/);
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("link", { name: `Agent task ${id}` })).toBeVisible();
  await page.getByLabel("Agent only").click();
  await expect(rows).toHaveCount(3);

  // Inline edits on a list row: priority and assignee.
  await page.getByLabel(`Priority of Person task ${id}`).selectOption("urgent");
  await expect(page.getByLabel(`Priority of Person task ${id}`)).toHaveValue("urgent");
  await page.getByLabel(`Assignee of Person task ${id}`).selectOption({ label: "Fay Follow" });
  await page.reload();
  await expect(page.getByLabel(`Priority of Person task ${id}`)).toHaveValue("urgent");
  await expect(page.getByLabel(`Assignee of Person task ${id}`)).toHaveValue(session.user.id);

  // A row opens the sheet over the board; Expand points at the full page; Close keeps the board.
  await rows
    .filter({ hasText: `Person task ${id}` })
    .getByText("Platform")
    .click();
  await expect(page).toHaveURL(new RegExp(`task=${person.id}`));
  const sheet = page.getByRole("dialog", { name: "Task" });
  await expect(sheet.getByRole("heading", { name: `Person task ${id}` })).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Expand ↗" })).toHaveAttribute(
    "href",
    `${base}/tasks/${person.id}`,
  );

  // Someone else changes the task while the title is being edited: a banner, not an overwrite.
  await sheet.getByRole("button", { name: `Person task ${id}` }).click();
  await sheet.getByLabel("Title").fill(`My title ${id}`);
  const current = await (await page.request.get(`/api/tasks/${person.id}`)).json();
  await request.patch(`/api/tasks/${person.id}`, {
    headers: { authorization: `Bearer ${token}`, "if-match": String(current.version) },
    data: { description: "Changed elsewhere." },
  });
  await expect(sheet.getByText(/Updated by .* while you were editing\./)).toBeVisible();
  await expect(sheet.getByLabel("Title")).toHaveValue(`My title ${id}`);
  await sheet.getByRole("button", { name: "Keep mine" }).click();
  await expect(sheet.getByText(/while you were editing/)).toHaveCount(0);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("heading", { name: `My title ${id}` })).toBeVisible();

  // Reload drops the edit and shows the current value.
  await sheet.getByRole("button", { name: `My title ${id}` }).click();
  await sheet.getByLabel("Title").fill("Discarded");
  const again = await (await page.request.get(`/api/tasks/${person.id}`)).json();
  await request.patch(`/api/tasks/${person.id}`, {
    headers: { authorization: `Bearer ${token}`, "if-match": String(again.version) },
    data: { title: `Agent title ${id}` },
  });
  await expect(sheet.getByText(/Updated by .* while you were editing\./)).toBeVisible();
  await sheet.getByRole("button", { name: "Reload" }).click();
  await expect(sheet.getByRole("heading", { name: `Agent title ${id}` })).toBeVisible();
  await expect(sheet.getByLabel("Title")).toHaveCount(0);

  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/task=/);

  // A Kanban card opens the sheet too.
  await page.goto(`${base}/board?view=kanban`);
  await page
    .getByRole("listitem", { name: `Agent task ${id}` })
    .getByText("low")
    .click();
  await expect(
    page.getByRole("dialog", { name: "Task" }).getByRole("heading", { name: `Agent task ${id}` }),
  ).toBeVisible();
});
