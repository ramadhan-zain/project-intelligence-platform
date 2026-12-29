// Designer interface (T-083, FR-6.3, AC-21) against the dev stack: a designer publishes a design reference for a
// requirement and asks for its review; work started before approval shows as an outstanding design dependency;
// the owner sees the reference on the requirement, leaves feedback and approves it; a viewer reads it but cannot
// edit or comment.
import { randomUUID } from "node:crypto";
import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";

const PASSWORD = "correct horse battery";

async function signUpOwner(page: Page, id: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Olive Owner");
  await page.getByLabel("E-mail").fill(`design-owner-${id}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill(`Design ${id}`);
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
  role: "designer" | "viewer",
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

test("a designer publishes and asks for review; the owner comments and approves; a viewer only reads", async ({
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
    await page.request.post(`/api/projects/${project.id}/requirements`, { data: { title: "Pay by card" } })
  ).json();
  const desi = await join(
    browser,
    page.request,
    { orgId, projectId: project.id },
    "Desi Designer",
    "designer",
  );
  const vic = await join(browser, page.request, { orgId, projectId: project.id }, "Vic Viewer", "viewer");

  // Desi publishes a Figma link for REQ-1 from the Design view and asks for a review.
  await desi.goto(`${base}/design`);
  await expect(desi.getByRole("heading", { name: "Design", exact: true })).toBeVisible();
  await expect(desi.getByText("No design references yet.")).toBeVisible();
  await desi.getByRole("button", { name: "New design reference" }).click();
  const dialog = desi.getByRole("dialog", { name: "New design reference" });
  await dialog.getByLabel("Title").fill("Checkout flow");
  await dialog.getByLabel("Link").fill("https://www.figma.com/file/abc/Checkout");
  await dialog.getByLabel("Requirement").selectOption({ label: "REQ-1 · Pay by card" });
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(desi.getByRole("heading", { name: "Checkout flow" })).toBeVisible();
  await expect(desi.getByText("not reviewed", { exact: true })).toBeVisible();
  await expect(desi.getByRole("link", { name: "Open design ↗" })).toHaveAttribute(
    "href",
    "https://www.figma.com/file/abc/Checkout",
  );
  await desi.getByRole("button", { name: "Ask for review" }).click();
  await expect(desi.getByText("Review requested.")).toBeVisible();
  await expect(desi.getByText("in review", { exact: true })).toBeVisible();

  // Work starts on a task of REQ-1 before the design is approved: an outstanding design dependency.
  const started = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, {
      data: { title: `Card form ${id}`, status: "in_progress" },
    })
  ).json();
  await page.request.put(`/api/requirements/${requirement.id}/tasks/${started.id}`);
  await desi.goto(`${base}/design`);
  const outstanding = desi.getByRole("list", { name: "Outstanding design dependencies" });
  await expect(outstanding.getByRole("link", { name: "Checkout flow" })).toBeVisible();
  await expect(outstanding.getByText("1 task started before approval")).toBeVisible();
  await expect(
    desi.getByRole("list", { name: "Design requirements" }).getByText("0 of 1 design approved"),
  ).toBeVisible();

  // The owner finds it on REQ-1 with its author, leaves feedback and approves it.
  await page.goto(`${base}/requirements/${requirement.id}`);
  const designs = page.getByRole("region", { name: "Design references" });
  await expect(designs.getByText("by Desi Designer")).toBeVisible();
  await designs.getByRole("link", { name: "Checkout flow" }).click();
  await expect(page.getByText("0 of 1 task done")).toBeVisible();
  await page.getByLabel("Write feedback").fill("Make the pay button bigger.");
  await page.getByRole("button", { name: "Comment" }).click();
  await expect(
    page.getByRole("list", { name: "Feedback comments" }).getByText("Make the pay button bigger."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Approve design" }).click();
  const approve = page.getByRole("dialog", { name: "Approve Checkout flow?" });
  await approve.getByLabel("Comment").fill("Good to build");
  await approve.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Design approved.")).toBeVisible();
  const history = page.getByRole("list", { name: "Review history" });
  await expect(history.getByText(/decided by Olive Owner/)).toBeVisible();
  await expect(history.getByText("Good to build")).toBeVisible();

  // Nothing is outstanding once approved.
  await desi.goto(`${base}/design`);
  await expect(desi.getByText("None: no work has started on a design that is not approved.")).toBeVisible();

  // Vic sees the reference and its feedback, but cannot edit, review or comment.
  await vic.goto(`${base}/requirements/${requirement.id}`);
  await vic
    .getByRole("region", { name: "Design references" })
    .getByRole("link", { name: "Checkout flow" })
    .click();
  await expect(vic.getByText("approved", { exact: true })).toBeVisible();
  await expect(vic.getByText("Make the pay button bigger.")).toBeVisible();
  await expect(vic.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(vic.getByRole("button", { name: "Ask for review" })).toHaveCount(0);
  await expect(vic.getByLabel("Write feedback")).toHaveCount(0);
});
