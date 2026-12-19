// Documents (T-074, FR-11.2, FR-11.5, BR-013, S-10) against the dev stack: create and edit a native Markdown
// document with Write / Preview, compare two versions, restore one as a new version, and see the Generated and
// Agent markers on list and reader. Generated and agent documents arrive through later tasks, so this test writes
// them as the owner role (`make test-e2e` loads infra/.env).
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

test("write, compare, restore, and see derived content marked", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Dora Docs");
  await page.getByLabel("E-mail").fill(`docs-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Docs ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Library ${id}` } })
  ).json();

  // Create through the dialog; the editor opens.
  await page.goto(`/${slug}/p/${project.id}/docs`);
  await expect(page.getByText("No documents match.")).toBeVisible();
  await page.getByRole("button", { name: "New document" }).click();
  const dialog = page.getByRole("dialog", { name: "New document" });
  await dialog.getByLabel("Title").fill(`Runbook ${id}`);
  await dialog.getByLabel("Category").selectOption("deployment");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Edit document" })).toBeVisible();

  await page.getByLabel("Content").fill("# Steps\nalpha\nbeta\ngamma");
  await page.getByRole("tab", { name: "preview" }).click();
  await expect(page.getByRole("heading", { name: "Steps" })).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: `Runbook ${id}` })).toBeVisible();
  await expect(page.getByText("beta")).toBeVisible();

  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Content").fill("# Steps\nalpha\nBETA\ngamma\ndelta");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("BETA")).toBeVisible();

  // Versions: v1 (created empty), v2, v3. The latest two are compared by default.
  await page.getByRole("link", { name: /Versions \(3\)/ }).click();
  await expect(page.getByText("v2 → v3")).toBeVisible();
  await expect(page.locator('[data-op="delete"]', { hasText: "beta" }).first()).toBeVisible();
  await expect(page.locator('[data-op="insert"]', { hasText: "BETA" }).first()).toBeVisible();
  await expect(page.locator('[data-op="insert"]', { hasText: "delta" }).first()).toBeVisible();
  await expect(page.getByText("2 lines added · 1 removed")).toBeVisible();
  await page.getByRole("button", { name: "Inline" }).click();
  await expect(page.getByText("Inline diff")).toBeVisible();

  // Any two versions; then restore v2 as v4.
  await page.getByLabel("From v1").check();
  await expect(page.getByText("v1 → v3")).toBeVisible();
  await page.getByLabel("From v2").check();
  await page.getByRole("button", { name: "Restore v2…" }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText("Restored v2 as v4.")).toBeVisible();
  await page.getByRole("link", { name: "Back to document" }).click();
  await expect(page.getByText("beta")).toBeVisible();
  await expect(page.getByText(/v4 · updated/)).toBeVisible();

  // Derived content is marked on list and reader (BR-012, BR-013).
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL for the generated and agent documents");
  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  let generatedId = "";
  try {
    const [generated] =
      await sql`insert into documents (organization_id, project_id, title, origin, generator, content)
      values (${orgId}, ${project.id}, ${`Weekly report ${id}`}, 'generated', 'report-gen 0.3', 'All good.') returning id`;
    generatedId = generated?.id as string;
    await sql`insert into documents (organization_id, project_id, title, origin, content)
      values (${orgId}, ${project.id}, ${`Refund notes ${id}`}, 'agent', 'Edge cases.')`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  await page.goto(`/${slug}/p/${project.id}/docs`);
  const list = page.getByRole("list", { name: "Documents" });
  await expect(list.getByRole("link", { name: new RegExp(`Weekly report ${id}`) })).toContainText(
    "Generated · report-gen 0.3",
  );
  await expect(list.getByRole("link", { name: new RegExp(`Refund notes ${id}`) })).toContainText("Agent");
  // The filter lives in the URL: the box shows checked once the navigation lands.
  await page.getByRole("checkbox", { name: "generated" }).click();
  await expect(page).toHaveURL(/origin=generated/);
  await expect(page.getByRole("checkbox", { name: "generated" })).toBeChecked();
  await expect(list.getByRole("link")).toHaveCount(1);

  await page.goto(`/${slug}/p/${project.id}/docs/${generatedId}`);
  await expect(page.getByText("Generated · report-gen 0.3")).toBeVisible();
  await expect(page.getByText("Derived by report-gen 0.3 — not a source document.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
});
