// Organization admin (T-071, FR-1.1, FR-1.2, S-04) against the dev stack: an owner invites by e-mail, the invitee
// joins through the link, cannot see or open the admin screen as a member, and the owner changes their role,
// suspends and reactivates them; the owner sets the report time zone (T-126).
import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "@playwright/test";

const PASSWORD = "correct horse battery";

async function signUpOwner(page: Page, id: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Olive Owner");
  await page.getByLabel("E-mail").fill(`owner-${id}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill(`Admin ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  return new URL(page.url()).pathname.split("/")[1] as string;
}

async function joinByLink(browser: Browser, link: string, email: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(new URL(link).pathname);
  await expect(page.getByText(`invited ${email}`, { exact: false })).toBeVisible();
  await expect(page.getByLabel("E-mail")).toHaveValue(email);
  await page.getByLabel("Your name").fill("Max Member");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account and join" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  return page;
}

test("owner invites, the invitee joins, and the owner manages the member", async ({ page, browser }) => {
  const id = randomUUID().slice(0, 8);
  const slug = await signUpOwner(page, id);

  await page.getByRole("link", { name: "Settings & members" }).click();
  await expect(page.getByRole("heading", { name: "Organization settings" })).toBeVisible();

  const email = `member-${id}@example.test`;
  await page.getByRole("button", { name: "Invite member" }).click();
  await page.getByLabel("E-mails").fill(email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const link = (await page.getByTestId("invitation-link").textContent()) as string;
  await expect(page.getByRole("cell", { name: email })).toBeVisible();

  // The invitee joins as a member: no admin link, and the route answers with the 403 page.
  const member = await joinByLink(browser, link, email);
  await expect(member.getByRole("link", { name: "Settings & members" })).toHaveCount(0);
  await member.goto(`/${slug}/settings`);
  await expect(member.getByText("403 · No access.")).toBeVisible();

  // Back as the owner: the invitation is used, the member is listed.
  await page.reload();
  await expect(page.getByText("No pending invitations.")).toBeVisible();
  const row = page.getByRole("row", { name: /Max Member/ });
  await expect(row.getByRole("cell", { name: "active" })).toBeVisible();

  await row.getByLabel("Role of Max Member").selectOption("admin");
  await expect(row.getByLabel("Role of Max Member")).toHaveValue("admin");
  await row.getByRole("button", { name: "Suspend" }).click();
  await expect(row.getByRole("cell", { name: "suspended" })).toBeVisible();
  await row.getByRole("button", { name: "Reactivate" }).click();
  await expect(row.getByRole("cell", { name: "active" })).toBeVisible();

  // The owner row is protected.
  const ownerRow = page.getByRole("row", { name: /Olive Owner/ });
  await expect(ownerRow.getByLabel("Role of Olive Owner")).toBeDisabled();
  await expect(ownerRow.getByText("last owner")).toBeVisible();

  // Now an admin, the member sees the screen.
  await member.reload();
  await expect(member.getByRole("heading", { name: "Organization settings" })).toBeVisible();
  await member.context().close();
});

test("owner sets the report time zone in general settings (T-126, OQ-183)", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  await signUpOwner(page, id);
  await page.getByRole("link", { name: "Settings & members" }).click();
  await expect(page.getByRole("heading", { name: "Organization settings" })).toBeVisible();

  // The form shows before the organization loads, UTC included: wait for it, or the load resets the choice.
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(`Admin ${id}`);
  const timeZone = page.getByLabel("Time zone");
  await expect(timeZone).toHaveValue("UTC");
  await timeZone.selectOption("Asia/Jakarta");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Jakarta");
});
