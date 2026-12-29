// QA interface (T-084, FR-6.4, AC-22) against the dev stack: a task in review shows in the QA queue with its
// requirement's acceptance criteria; QA records a failed result and files a bug from it; the result shows on the
// task, on the requirement and on the bug; a viewer reads it all but cannot record results or file bugs.
import { randomUUID } from "node:crypto";
import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";

const PASSWORD = "correct horse battery";

async function signUpOwner(page: Page, id: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Olive Owner");
  await page.getByLabel("E-mail").fill(`qa-owner-${id}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill(`QA ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  return {
    orgId: session.memberships[0].organization.id as string,
    slug: session.memberships[0].organization.slug as string,
  };
}

/** Invites `name` into the organization, signs them up in a new browser context and gives them a project role. */
async function join(
  browser: Browser,
  owner: APIRequestContext,
  where: { orgId: string; projectId: string },
  name: string,
  role: "qa" | "viewer",
) {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  const invitation = await (
    await owner.post(`/api/organizations/${where.orgId}/invitations`, { data: { email, role: "member" } })
  ).json();
  const token = new URL(invitation.link).pathname.split("/").pop() as string;
  const context = await browser.newContext();
  const page = await context.newPage();
  const signedUp = await page.request.post("/api/auth/sign-up", {
    data: { name, email, password: PASSWORD, invitation_token: token },
  });
  expect(signedUp.status()).toBe(201);
  const user = (await signedUp.json()).user;
  const added = await owner.post(`/api/projects/${where.projectId}/members`, {
    data: { user_id: user.id, role },
  });
  expect(added.status()).toBe(201);
  return page;
}

test("QA tests a task in review against its acceptance criteria, records a failure and files a bug", async ({
  page,
  browser,
}) => {
  const id = randomUUID().slice(0, 8);
  const { orgId, slug } = await signUpOwner(page, id);
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Checkout ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  const requirement = await (
    await page.request.post(`/api/projects/${project.id}/requirements`, {
      data: { title: "Pay by card", acceptance_criteria: "A valid card is charged exactly once." },
    })
  ).json();
  const task = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, {
      data: { title: `Card form ${id}`, status: "in_review" },
    })
  ).json();
  await page.request.put(`/api/requirements/${requirement.id}/tasks/${task.id}`);
  const quinn = await join(browser, page.request, { orgId, projectId: project.id }, "Quinn Tester", "qa");
  const vic = await join(browser, page.request, { orgId, projectId: project.id }, "Vic Viewer", "viewer");

  // Quinn finds the task ready for testing with what it must satisfy.
  await quinn.goto(`${base}/qa`);
  await expect(quinn.getByRole("heading", { name: "QA", exact: true })).toBeVisible();
  const entry = quinn.getByRole("list", { name: "Tasks ready for testing" }).getByRole("listitem", {
    name: `Card form ${id}`,
  });
  await expect(entry.getByText("not tested yet")).toBeVisible();
  await expect(
    entry
      .getByRole("region", { name: "Acceptance criteria of REQ-1" })
      .getByText("A valid card is charged exactly once."),
  ).toBeVisible();

  // Quinn records a failure against REQ-1 and files a bug from it.
  await entry.getByRole("button", { name: "Record result" }).click();
  const dialog = quinn.getByRole("dialog", { name: `Test Card form ${id}` });
  await dialog.getByLabel("What was tested").fill("Pay with a valid card");
  await dialog.getByLabel("Requirement").selectOption({ label: "REQ-1 · Pay by card" });
  await dialog.getByLabel("Result", { exact: true }).selectOption("failed");
  await dialog.getByLabel("Notes").fill("The card is charged twice.");
  await dialog.getByRole("button", { name: "Record" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(entry.getByText("last: failed")).toBeVisible();

  const results = quinn.getByRole("list", { name: "Test results" });
  await expect(results.getByText("Pay with a valid card")).toBeVisible();
  await results.getByRole("button", { name: "File bug" }).click();
  await expect(results.getByText("Bug:")).toBeVisible();
  await expect(entry.getByText("1 open bug")).toBeVisible();

  // The bug is a task of type bug that names the result it came from.
  await results.getByRole("link", { name: "Pay with a valid card" }).click();
  await expect(quinn.getByRole("heading", { name: "Pay with a valid card" })).toBeVisible();
  await expect(
    quinn
      .getByRole("list", { name: "QA result this bug was filed from" })
      .getByText("Pay with a valid card")
      .first(),
  ).toBeVisible();

  // The result shows on the task and on the requirement.
  await quinn.goto(`${base}/tasks/${task.id}`);
  const onTask = quinn.getByRole("list", { name: "QA results" });
  await expect(onTask.getByText("failed", { exact: true })).toBeVisible();
  await expect(onTask.getByText("tested by Quinn Tester", { exact: false })).toBeVisible();
  await page.goto(`${base}/requirements/${requirement.id}`);
  await expect(
    page.getByRole("list", { name: "QA results" }).getByText("Pay with a valid card").first(),
  ).toBeVisible();

  // Vic reads the queue and results but cannot record or file.
  await vic.goto(`${base}/qa`);
  await expect(
    vic.getByRole("list", { name: "Test results" }).getByText("Pay with a valid card").first(),
  ).toBeVisible();
  await expect(vic.getByRole("button", { name: "Record result" })).toHaveCount(0);
  await expect(vic.getByRole("button", { name: "File bug" })).toHaveCount(0);
});
