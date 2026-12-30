// Client portal (T-082, FR-6.5, FR-10.3, AC-23, AC-27, AC-28) against the dev stack: the owner shares a project
// with the client's organization from Settings → Sharing, choosing documents and tasks; the client finds it under
// "Shared with …", sees the overview, upcoming work and only the shared document, never the internal one; once the
// owner revokes the share, the client's next load says it is not shared.
import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

const PASSWORD = "correct horse battery";

async function signUp(page: Page, name: string, orgName: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(name);
  await page
    .getByLabel("E-mail")
    .fill(`${name.split(" ")[0]?.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill(orgName);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  return {
    orgId: session.memberships[0].organization.id as string,
    slug: session.memberships[0].organization.slug as string,
  };
}

test("an owner shares a project; the client sees only what is shared; revoking ends it", async ({
  page,
  browser,
}) => {
  const id = randomUUID().slice(0, 8);
  const acme = await signUp(page, "Olive Owner", `Acme ${id}`);
  const project = await (
    await page.request.post("/api/projects", {
      data: { organization_id: acme.orgId, name: `Checkout ${id}`, description: "Card checkout" },
    })
  ).json();
  for (const doc of [
    { title: "Release plan", content: "# Release plan\n\nBeta in March.", visibility: "shared" },
    { title: "Ops runbook", content: "Internal only.", visibility: "project" },
  ]) {
    expect((await page.request.post(`/api/projects/${project.id}/documents`, { data: doc })).status()).toBe(
      201,
    );
  }
  expect(
    (
      await page.request.post(`/api/projects/${project.id}/tasks`, {
        data: { title: "Retry declined cards" },
      })
    ).status(),
  ).toBe(201);

  const clientContext = await browser.newContext();
  const client = await clientContext.newPage();
  const globex = await signUp(client, "Cleo Client", `Globex ${id}`);
  // Before any share, the client's projects page lists nothing of Acme.
  await expect(client.getByText(`Checkout ${id}`)).toHaveCount(0);

  // The owner shares the project from Settings → Sharing, with tasks and documents.
  await page.goto(`/${acme.slug}/p/${project.id}/settings/sharing`);
  await expect(page.getByText("Not shared with any organization.")).toBeVisible();
  await page.getByRole("button", { name: "Share project" }).click();
  const dialog = page.getByRole("dialog", { name: "Share project" });
  await dialog.getByLabel("Organization slug").fill(globex.slug);
  await dialog.getByRole("checkbox", { name: /Documents/ }).check();
  await dialog.getByRole("button", { name: "Share" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("row", { name: new RegExp(`Globex ${id}`) });
  await expect(row).toBeVisible();
  await expect(row.getByText("Tasks")).toBeVisible();
  await expect(row.getByText("Documents")).toBeVisible();

  // The client finds it under "Shared with Globex …" and opens the portal.
  await client.goto(`/${globex.slug}`);
  await expect(client.getByRole("heading", { name: `Shared with Globex ${id}` })).toBeVisible();
  await client.getByRole("link", { name: new RegExp(`Checkout ${id}`) }).click();
  await expect(client.getByRole("heading", { name: `Checkout ${id}` })).toBeVisible();
  await expect(client.getByText(`Shared by Acme ${id}`)).toBeVisible();
  await expect(client.getByText("Card checkout")).toBeVisible();
  await expect(client.getByText("Retry declined cards")).toBeVisible();
  await expect(client.getByRole("link", { name: "Release plan" })).toBeVisible();
  await expect(client.getByText("Ops runbook")).toHaveCount(0);
  // No internal navigation: none of the project's own views are offered.
  await expect(client.getByRole("navigation", { name: "Project" })).toHaveCount(0);

  await client.getByRole("link", { name: "Release plan" }).click();
  await expect(client.getByRole("heading", { name: "Release plan" }).first()).toBeVisible();
  await expect(client.getByText("Beta in March.")).toBeVisible();

  // The owner revokes; the client's next load is refused.
  await page.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog", { name: "Revoke share" }).getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText(/^Revoked /)).toBeVisible();

  await client.goto(`/${globex.slug}/shared/${project.id}`);
  await expect(client.getByText("This project is not shared with your organization")).toBeVisible();
  await client.goto(`/${globex.slug}`);
  await expect(client.getByRole("heading", { name: `Shared with Globex ${id}` })).toHaveCount(0);
  await clientContext.close();
});
