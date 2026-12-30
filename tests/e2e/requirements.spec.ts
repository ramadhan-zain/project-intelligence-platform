// Requirements (T-080, FR-5.6, FR-5.7, FR-5.11, AC-11, AC-12) and change requests (T-081, FR-5.9, BR-011) against
// the dev stack: create a requirement, approve it, change it through an approved change request into v2 while v1
// stays, compare the two, link a task and see the requirement from the task's side.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("create, approve, change through a change request, compare, and link a task", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Rita Requirements");
  await page.getByLabel("E-mail").fill(`req-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Req ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Checkout ${id}` } })
  ).json();
  const task = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, { data: { title: `Card form ${id}` } })
  ).json();

  // Create through the dialog: REQ-1, version 1, a draft.
  await page.goto(`/${slug}/p/${project.id}/requirements`);
  await expect(page.getByText("No requirements match.")).toBeVisible();
  await page.getByRole("button", { name: "New requirement" }).click();
  const dialog = page.getByRole("dialog", { name: "New requirement" });
  await dialog.getByLabel("Title").fill("Pay by card");
  await dialog.getByLabel("Acceptance criteria").fill("Visa is accepted.");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Pay by card" })).toBeVisible();
  await expect(page.getByText("REQ-1", { exact: true })).toBeVisible();
  await expect(page.getByText("v1 draft")).toBeVisible();

  // Approve v1.
  await page.getByRole("button", { name: "Approve v1" }).click();
  const approve = page.getByRole("dialog", { name: "Approve REQ-1 v1?" });
  await approve.getByLabel("Comment").fill("Agreed with the client");
  await approve.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("v1 approved.")).toBeVisible();
  await expect(page.getByText("v1 approved", { exact: true })).toBeVisible();

  // Approved: no direct edit; the change goes through a change request, and its approval makes v2.
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await page.getByRole("button", { name: "+ Propose change" }).click();
  const proposal = page.getByRole("form", { name: "Propose a change" });
  await proposal.getByLabel("Change request title").fill("Accept Mastercard");
  await proposal.getByLabel("Reason").fill("Asked by the client");
  await proposal.getByLabel("Acceptance criteria").fill("Visa and Mastercard are accepted.");
  await proposal.getByRole("button", { name: "Submit for decision" }).click();
  await expect(page.getByText("Change request submitted for decision.")).toBeVisible();
  await expect(page.getByText("v1 approved", { exact: true })).toBeVisible();
  const changes = page.getByRole("region", { name: "Change requests" });
  await changes.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("dialog", { name: "Approve CR-1?" }).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("CR-1 approved: the requirement has a new version.")).toBeVisible();
  await expect(page.getByText("v2 approved", { exact: true })).toBeVisible();

  // Compare v1 and v2.
  await changes.getByRole("link", { name: "made v2" }).click();
  await expect(page.getByText("v1 → v2")).toBeVisible();
  const criteria = page.getByRole("figure", { name: "Acceptance criteria" });
  await expect(criteria.getByText("Acceptance criteria · changed")).toBeVisible();
  await expect(criteria.locator('[data-op="delete"]', { hasText: "Visa is accepted." })).toBeVisible();
  await expect(
    criteria.locator('[data-op="insert"]', { hasText: "Visa and Mastercard are accepted." }),
  ).toBeVisible();
  await expect(page.getByRole("figure", { name: "Title" }).getByText("Title · unchanged")).toBeVisible();
  const versions = page.getByRole("table", { name: "Versions" });
  await expect(versions.getByText(/approved by Rita Requirements/).first()).toBeVisible();

  // Link the task, then see the requirement from the task.
  await page.getByRole("link", { name: "Back to requirement" }).click();
  await page.getByRole("button", { name: "+ Link task" }).click();
  await page.getByLabel("Find a task to link").fill(id);
  await page.getByRole("button", { name: `Link: Card form ${id}` }).click();
  const linked = page.getByRole("region", { name: "Linked tasks" });
  await expect(linked.getByRole("link", { name: `Card form ${id}` })).toBeVisible();

  await page.goto(`/${slug}/p/${project.id}/tasks/${task.id}`);
  const fromTask = page.getByRole("region", { name: "Requirements" });
  await expect(fromTask.getByText("REQ-1")).toBeVisible();
  await expect(fromTask.getByRole("link", { name: "Pay by card" })).toBeVisible();
  await expect(fromTask.getByText("v2 approved")).toBeVisible();
});
