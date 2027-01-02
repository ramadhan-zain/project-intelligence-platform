// Reports across projects (T-094, S-15, FR-12.5, AC-25; OQ-194, OQ-196) against the dev stack: an owner sees the
// reports of all three projects; a member of two of them sees exactly those two, in the list and in the project
// filter; the type filter lives in the query string and a title opens the report's document.
import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "@playwright/test";
import postgres from "postgres";

const PASSWORD = "correct horse battery";
const ownerUrl = process.env.DATABASE_MIGRATION_URL;

async function joinByLink(browser: Browser, link: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(new URL(link).pathname);
  await page.getByLabel("Your name").fill("Max Member");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account and join" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  return page;
}

const openReports = async (page: Page) => {
  await page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
};

test("a member with 2 of 3 projects sees exactly their reports", async ({ page, browser }) => {
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to write the reports the worker makes at 08:00");
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill(`Olive ${id}`);
  await page.getByLabel("E-mail").fill(`reports-${id}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill(`Reporting ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;

  const create = async (name: string) =>
    (await (
      await page.request.post("/api/projects", {
        data: { organization_id: orgId, name, visibility: "members" },
      })
    ).json()) as { id: string };
  const apollo = await create(`Apollo ${id}`);
  const borealis = await create(`Borealis ${id}`);
  const cassini = await create(`Cassini ${id}`);

  const invitation = await page.request.post(`/api/organizations/${orgId}/invitations`, {
    data: { email: `member-${id}@example.test`, role: "member" },
  });
  expect(invitation.status()).toBe(201);
  const member = await joinByLink(browser, (await invitation.json()).link as string);
  const memberId = (await (await member.request.get("/api/auth/session")).json()).user.id as string;
  for (const p of [apollo, borealis]) {
    const added = await page.request.post(`/api/projects/${p.id}/members`, {
      data: { user_id: memberId, role: "developer" },
    });
    expect(added.status()).toBe(201);
  }

  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  const ids: Record<string, string> = {};
  try {
    for (const [p, type, start, end] of [
      [apollo, "daily_development_summary", "2026-12-31", "2026-12-31"],
      [apollo, "weekly_project_summary", "2026-12-21", "2026-12-27"],
      [borealis, "daily_development_summary", "2026-12-31", "2026-12-31"],
      [cassini, "daily_development_summary", "2026-12-31", "2026-12-31"],
    ] as const) {
      const title = `${type === "weekly_project_summary" ? "Weekly project summary" : "Daily development summary"} ${start}`;
      const [row] = await sql`insert into documents
          (organization_id, project_id, title, origin, generator, visibility, external_id, metadata, content)
        values (${orgId}, ${p.id}, ${title}, 'generated', 'pip-reports/1', 'project',
          ${`report:${type}:${start}`},
          ${sql.json({ report_type: type, period_start: start, period_end: end, time_zone: "UTC" })},
          ${`# ${title}`})
        returning id`;
      ids[`${p.id}:${type}`] = row?.id as string;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }

  // The owner sees all three projects' reports, newest period first.
  await openReports(page);
  await expect(page.getByText("4 reports from 3 projects.")).toBeVisible();
  const rows = page.getByRole("table", { name: "Reports" }).locator("tbody tr");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3)).toContainText("Weekly project summary");
  await expect(rows.nth(3)).toContainText("Dec 21, 2026 – Dec 27, 2026");

  // The member sees exactly the two projects they are a member of (AC-25).
  await openReports(member);
  await expect(member.getByText("3 reports from 2 projects.")).toBeVisible();
  const theirs = member.getByRole("table", { name: "Reports" });
  await expect(theirs.getByRole("link", { name: `Apollo ${id}` }).first()).toBeVisible();
  await expect(theirs.getByRole("link", { name: `Borealis ${id}` })).toBeVisible();
  await expect(theirs.getByText(`Cassini ${id}`)).toHaveCount(0);
  const choices = member.getByLabel("Project", { exact: true }).locator("option");
  await expect(choices).toHaveText(["All projects", `Apollo ${id}`, `Borealis ${id}`]);

  await member.getByLabel("Report type").selectOption("weekly_project_summary");
  await expect(member).toHaveURL(/type=weekly_project_summary/);
  await expect(theirs.locator("tbody tr")).toHaveCount(1);
  await theirs.getByRole("link", { name: "Weekly project summary 2026-12-21" }).click();
  await expect(member).toHaveURL(
    new RegExp(`/p/${apollo.id}/docs/${ids[`${apollo.id}:weekly_project_summary`]}`),
  );
  await expect(
    member.getByRole("heading", { name: "Weekly project summary 2026-12-21" }).first(),
  ).toBeVisible();
});
