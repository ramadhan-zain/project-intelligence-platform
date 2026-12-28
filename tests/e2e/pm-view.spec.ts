// PM overview (T-077, FR-6.2, FR-6.7, AC-13; S-12) against the dev stack: the progress figure names its rule and
// inputs in "How this is counted" with the counted tasks on demand; changing the project's progress rule in its
// settings changes both the figure and the explanation; a distribution segment opens the board filtered.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("progress explains its rule and inputs, and follows a change of rule", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Pam Progress");
  await page.getByLabel("E-mail").fill(`pm-view-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Progress ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", {
      data: { organization_id: session.memberships[0].organization.id, name: `Orbit ${id}` },
    })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  for (const task of [
    { title: `Shipped ${id}`, status: "done", priority: "high" },
    { title: `Next ${id}`, status: "todo", priority: "low" },
    { title: `Doing ${id}`, status: "in_progress", priority: "medium" },
    { title: `Dropped ${id}`, status: "cancelled", priority: "urgent" },
  ]) {
    expect((await page.request.post(`/api/projects/${project.id}/tasks`, { data: task })).status()).toBe(201);
  }

  // Task count (default rule, OQ-006): 1 done of 3 counted, the cancelled one left out.
  await page.goto(`${base}/overview`);
  const explain = page.getByRole("region", { name: "How this is counted" });
  await expect(explain.getByText("Task count")).toBeVisible();
  await expect(explain.getByText("done 1 · all 4 · cancelled 1 → 1 ÷ 3")).toBeVisible();
  await expect(explain.getByText("33%")).toBeVisible();
  await expect(page.getByText(/^33% done \(rule: task count\)/)).toBeVisible();

  await explain.getByRole("button", { name: "Show the 3 counted tasks" }).click();
  const counted = explain.getByRole("list", { name: "Counted tasks" });
  await expect(counted.getByRole("listitem")).toHaveCount(3);
  await expect(counted.getByText(`Dropped ${id}`)).toHaveCount(0);

  // Priority-weighted (OQ-096): high 3 of 3 + 1 + 2 → 50 %; the explanation follows.
  await explain.getByRole("link", { name: "change" }).click();
  await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible();
  await page.getByLabel("Progress rule").selectOption("priority_weighted");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.goto(`${base}/overview`);
  await expect(explain.getByText("Priority-weighted")).toBeVisible();
  await expect(explain.getByText("done weight 3 · counted weight 6 → 3 ÷ 6")).toBeVisible();
  await expect(explain.getByText("50%")).toBeVisible();
  await expect(page.getByText(/^50% done \(rule: priority-weighted\)/)).toBeVisible();

  // A distribution segment opens the board filtered to it.
  await page.getByRole("region", { name: "By status" }).getByRole("link", { name: /^todo/ }).click();
  await expect(page).toHaveURL(/\/board\?status=todo/);
  await expect(page.getByRole("link", { name: `Next ${id}` })).toBeVisible();
});
