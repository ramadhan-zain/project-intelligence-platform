// Gantt (T-078, FR-5.13, D-006, OQ-035; S-13) against the dev stack: bars grouped by milestone with the target as a
// marker and a today line; a dependency arrow; blocked and overdue tasks say so; a derived start, a due-date marker
// and the Unscheduled lane; the board's filters and zoom in the query string; a bar opens the task sheet; dragging a
// platform bar moves its dates while a synchronized bar is locked with the reason; a second viewer follows over SSE.
import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function createTask(request: APIRequestContext, projectId: string, body: Record<string, unknown>) {
  const res = await request.post(`/api/projects/${projectId}/tasks`, { data: body });
  expect(res.status()).toBe(201);
  return (await res.json()) as { id: string; version: number };
}

test("schedule bars, markers, links, filters, sheet, drag and live updates", async ({ page, context }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Gus Gantt");
  await page.getByLabel("E-mail").fill(`gantt-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Gantt ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Plan ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  const milestone = await (
    await page.request.post(`/api/projects/${project.id}/milestones`, {
      data: { name: `Beta ${id}`, target_date: day(20) },
    })
  ).json();

  const design = await createTask(page.request, project.id, {
    title: `Design ${id}`,
    start_date: day(-2),
    due_date: day(3),
    milestone_id: milestone.id,
    priority: "high",
  });
  const build = await createTask(page.request, project.id, {
    title: `Build ${id}`,
    start_date: day(4),
    due_date: day(10),
    milestone_id: milestone.id,
  });
  await page.request.post(`/api/tasks/${build.id}/dependencies`, { data: { blocking_task_id: design.id } });
  await createTask(page.request, project.id, { title: `Late ${id}`, due_date: day(-3), status: "todo" });
  const started = await createTask(page.request, project.id, { title: `Started ${id}`, due_date: day(5) });
  await page.request.patch(`/api/tasks/${started.id}`, {
    headers: { "if-match": String(started.version) },
    data: { status: "in_progress" },
  });
  await createTask(page.request, project.id, { title: `Someday ${id}` });

  await page.goto(`${base}/gantt`);
  await expect(page.getByRole("heading", { level: 1, name: "Gantt" })).toBeVisible();
  const schedule = page.getByRole("list", { name: "Schedule" });
  // Grouped by milestone (target as ◆), then tasks without one.
  await expect(schedule.getByRole("button", { name: `Beta ${id}` })).toBeVisible();
  await expect(page.getByRole("img", { name: new RegExp(`Beta ${id} target`) })).toBeVisible();
  await expect(schedule.getByRole("button", { name: "No milestone" })).toBeVisible();
  await expect(page.getByTestId("today-line")).toBeAttached();
  // Dependency link, blocked and overdue in text.
  await expect(page.getByRole("img", { name: "1 dependency links" })).toBeVisible();
  await expect(page.locator(`[data-dependency="${design.id}-${build.id}"]`)).toBeAttached();
  await expect(page.locator(`[data-task="${build.id}"]`).getByText("⛔ blocked")).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`^Late ${id}: due .*, overdue$`) })).toBeVisible();
  // Derived start (first move to in_progress), a due-only marker, the Unscheduled lane.
  await expect(page.getByRole("link", { name: new RegExp(`^Started ${id}: .*derived`) })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`^Late ${id}: due `) })).toHaveText("▼");
  await expect(
    page.getByRole("region", { name: "Unscheduled" }).getByRole("link", { name: `Someday ${id}` }),
  ).toBeVisible();

  // The board's filters and zoom live in the query string.
  await page.getByLabel("Priority").selectOption("high");
  await expect(page).toHaveURL(/priority=high/);
  await expect(schedule.getByRole("link", { name: `Design ${id}` })).toBeVisible();
  await expect(schedule.getByRole("link", { name: `Build ${id}` })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/priority=/);
  await page.getByRole("link", { name: "day", exact: true }).click();
  await expect(page).toHaveURL(/zoom=day/);

  // A click on a bar opens the task sheet.
  const designBar = page.getByRole("link", { name: new RegExp(`^Design ${id}: `) });
  await designBar.click();
  const sheet = page.getByRole("dialog", { name: "Task" });
  await expect(sheet.getByRole("heading", { name: `Design ${id}` })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();

  // A second viewer of the chart.
  const other = await context.newPage();
  await other.goto(`${base}/gantt?zoom=day`);
  await expect(other.getByRole("link", { name: new RegExp(`^Design ${id}: `) })).toBeVisible();

  // Drag the platform bar two days right (32 px a day): both dates move; the other chart follows (SSE).
  const box = await designBar.boundingBox();
  if (!box) throw new Error("no bar");
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + 74, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByText(`Moved "Design ${id}"`)).toBeVisible();
  const moved = await (await page.request.get(`/api/tasks/${design.id}`)).json();
  expect(moved).toMatchObject({ start_date: day(0), due_date: day(5) });
  await expect(other.getByRole("link", { name: new RegExp(`^Design ${id}: .*→`) })).toHaveAttribute(
    "title",
    new RegExp(
      `→ ${new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${day(5)}T00:00:00Z`))}`,
    ),
  );

  // A synchronized task's bar is locked with the reason.
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to write a synchronized task");
  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    const [repo] =
      await sql`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${orgId}, ${project.id}, 'github', ${`acme-${id}/api`},
        ${`https://github.com/acme-${id}/api`}, 'main') returning id`;
    const [integration] = await sql`insert into repository_integrations (organization_id, project_id,
        repository_id, adapter_type, adapter_version) values (${orgId}, ${project.id}, ${repo?.id}, 'markdown',
        '1.0.0') returning id`;
    await sql`insert into tasks (organization_id, project_id, integration_id, source_type, external_id, title,
        status, start_date, due_date, source_path, source_reference)
      values (${orgId}, ${project.id}, ${integration?.id}, 'repository_adapter', 'API-9', ${`Synced ${id}`}, 'todo',
        ${day(1)}, ${day(6)}, 'tasks/API-9.md', 'tasks/API-9.md#API-9')`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  await page.reload();
  const synced = page.getByRole("link", { name: new RegExp(`^Synced ${id}: `) });
  await expect(synced).toHaveAttribute("data-locked", "true");
  await expect(synced).toHaveAttribute("title", /🔒 Synchronized from api/);
  const sbox = await synced.boundingBox();
  if (!sbox) throw new Error("no bar");
  await page.mouse.move(sbox.x + 10, sbox.y + sbox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sbox.x + 80, sbox.y + sbox.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText(new RegExp(`Can't move Synced ${id}: Synchronized from api`))).toBeVisible();
});
