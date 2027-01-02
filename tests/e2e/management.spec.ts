// Management view (T-088, S-14, FR-6.6, AC-25; OQ-190, OQ-192, D-011) against the dev stack: projects side by side,
// worst health first, the health panel names the rules that gave the label, resource allocation is open tasks
// per assignee per project and opens the board filtered, the health filter lives in the query string.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("projects side by side with explained health and open tasks per assignee", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(`Mo ${id}`);
  await page.getByLabel("E-mail").fill(`management-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Portfolio ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const me = session.user.id as string;
  const create = async (name: string) =>
    (await (await page.request.post("/api/projects", { data: { organization_id: orgId, name } })).json()) as {
      id: string;
    };
  const apollo = await create(`Apollo ${id}`);
  await create(`Borealis ${id}`);
  // Two days back, so no time zone puts the due date on today.
  const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const data of [
    { title: `Late ${id}`, status: "todo", due_date: past, assignee_id: me },
    { title: `Next ${id}`, status: "todo", assignee_id: me },
    { title: `Shipped ${id}`, status: "done", assignee_id: me },
    { title: `Nobody's ${id}`, status: "todo" },
  ]) {
    expect((await page.request.post(`/api/projects/${apollo.id}/tasks`, { data })).status()).toBe(201);
  }

  await page
    .getByRole("navigation", { name: "Organization" })
    .getByRole("link", { name: "Management" })
    .click();
  await expect(page.getByRole("heading", { name: "Management" })).toBeVisible();
  await expect(page.getByText(/^2 projects: 1 on track, 0 at risk, 1 off track;/)).toBeVisible();

  const table = page.getByRole("table", { name: "Projects" });
  const rows = table.locator("tbody tr");
  await expect(rows.nth(0)).toContainText(`Apollo ${id}`);
  await expect(rows.nth(0)).toContainText("Off track");
  await expect(rows.nth(1)).toContainText(`Borealis ${id}`);
  await expect(rows.nth(1)).toContainText("On track");

  await rows
    .nth(0)
    .getByRole("button", { name: /Off track/ })
    .click();
  const panel = page.getByRole("region", { name: `How the health of Apollo ${id} is found` });
  await expect(panel.getByText(/Off track: any overdue task or late milestone/)).toBeVisible();
  await expect(panel.getByRole("listitem").filter({ hasText: "Overdue task" })).toContainText("1");
  await expect(panel.getByText(/blocked for more than 3 days/)).toBeVisible();

  // D-011: the done task and the unassigned one are not counted.
  const allocation = page.getByRole("table", { name: "Resource allocation" });
  const mine = allocation.locator("tbody tr").filter({ hasText: `Mo ${id}` });
  await expect(mine.getByRole("link", { name: "2" })).toBeVisible();
  await expect(allocation.getByText(`Borealis ${id}`)).toHaveCount(0);

  await page.getByLabel("Health", { exact: true }).selectOption("on_track");
  await expect(page).toHaveURL(/health=on_track/);
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText(`Borealis ${id}`);
  await expect(page.getByText("Nobody has an open task.")).toBeVisible();

  await page.getByLabel("Health", { exact: true }).selectOption("");
  await mine.getByRole("link", { name: "2" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${apollo.id}/board\\?assignee=${me}`));
  await expect(page.getByRole("link", { name: `Late ${id}` })).toBeVisible();
});
