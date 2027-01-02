// Web shell smoke test (T-070, FR-9.13) against the dev stack: sign up → project list → project page, and a
// change made elsewhere appears on the open page without a reload (SSE).
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("sign up, open a project, see a new task arrive live, sign out and back in", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const email = `e2e-${id}@example.test`;
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Erin Endtoend");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`E2E ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();

  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByText("No projects yet")).toBeVisible();

  // The browser context carries the session cookie; create a project the way another client would.
  const session = await (await page.request.get("/api/auth/session")).json();
  const created = await page.request.post("/api/projects", {
    data: { organization_id: session.memberships[0].organization.id, name: `Apollo ${id}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();

  await page.reload();
  await page.getByRole("link", { name: new RegExp(`Apollo ${id}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${project.id}/overview$`));
  await expect(page.getByRole("heading", { name: `Apollo ${id}` })).toBeVisible();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
  await expect(page.getByText("No tasks yet.")).toBeVisible();

  const task = await page.request.post(`/api/projects/${project.id}/tasks`, {
    data: { title: `Ship it ${id}` },
  });
  expect(task.status()).toBe(201);
  // No reload: the stream's task.changed refreshes the list.
  await expect(page.getByRole("list", { name: "Latest tasks" }).getByText(`Ship it ${id}`)).toBeVisible();

  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  // Signed out, a project page sends to sign-in and back.
  await page.goto(`/e2e-${id}/p/${project.id}/overview`);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: `Apollo ${id}` })).toBeVisible();
});
