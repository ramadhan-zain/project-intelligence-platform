// Traceability chain view (T-085, FR-5.10; OQ-184 – OQ-187) against the dev stack: a requirement with nothing
// behind it shows every missing link as a gap; linking a specification through the screen and seeding a design
// reference, a merged pull request, a QA result and a client approval fills each step. Git records, QA results and
// client decisions arrive through webhooks, the QA view and the portal, so this test writes them as the owner role
// (`make test-e2e` loads infra/.env).
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

const STEPS = [
  "Design specification",
  "Tasks",
  "Branch / pull request",
  "Merged",
  "QA result",
  "Client acceptance",
];

test("a requirement's chain shows gaps, then every link type once linked", async ({ page }) => {
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to write Git records, QA results and approvals");
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Tess Trace");
  await page.getByLabel("E-mail").fill(`trace-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Trace ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const userId = session.user.id as string;
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Checkout ${id}` } })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  const requirement = await (
    await page.request.post(`/api/projects/${project.id}/requirements`, {
      data: { title: `Pay by card ${id}`, acceptance_criteria: "Visa is accepted" },
    })
  ).json();
  await page.request.post(`/api/projects/${project.id}/documents`, {
    data: { title: `Card payment spec ${id}`, type: "specification", content: "# Card payments" },
  });

  // Nothing behind the requirement: all six steps, each a gap.
  await page.goto(`${base}/requirements/${requirement.id}`);
  await page.getByRole("link", { name: "Traceability" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: `Traceability · Pay by card ${id}` }),
  ).toBeVisible();
  const chain = page.getByRole("list", { name: "Traceability chain" });
  for (const step of STEPS) {
    await expect(chain.getByRole("link", { name: new RegExp(`^${step}`) })).toContainText("Gap");
  }
  await expect(page.getByText("6 gaps in the chain.")).toBeVisible();
  await expect(page.getByText("Gap: no task is linked to this requirement.")).toBeVisible();
  await expect(page.getByText("Gap: no specification document or design reference is linked.")).toBeVisible();
  await expect(page.getByText("Gap: no QA result for the requirement or its tasks.")).toBeVisible();
  await expect(page.getByText("Gap: the client has not been asked to approve v1.")).toBeVisible();

  // Link the specification through the screen.
  await page.getByRole("button", { name: "+ Link specification" }).click();
  await page.getByRole("button", { name: `Link: Card payment spec ${id}` }).click();
  const specification = page.getByRole("region", { name: "Design specification" });
  await expect(specification.getByRole("link", { name: `Card payment spec ${id}` })).toBeVisible();
  await expect(chain.getByRole("link", { name: /^Design specification/ })).toContainText("Done");

  // Two tasks: one merged and tested, one with no Git link yet; a design reference; a client approval.
  const merged = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, { data: { title: `Card form ${id}` } })
  ).json();
  const missing = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, { data: { title: `Receipt email ${id}` } })
  ).json();
  for (const task of [merged, missing]) {
    await page.request.put(`/api/requirements/${requirement.id}/tasks/${task.id}`);
  }
  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    const [repo] =
      await sql`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${orgId}, ${project.id}, 'github', ${`acme-${id}/pay`},
        ${`https://github.com/acme-${id}/pay`}, 'main') returning id`;
    const [pr] =
      await sql`insert into pull_requests (organization_id, project_id, repository_id, number, title,
        head_branch, base_branch, status, url, merged_at, merge_commit_sha)
      values (${orgId}, ${project.id}, ${repo?.id}, 42, 'Card form', 'feature/card', 'main', 'merged',
        ${`https://github.com/acme-${id}/pay/pull/42`}, now(), ${"b".repeat(40)}) returning id`;
    await sql`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
      values (${orgId}, ${project.id}, ${merged.id}, ${pr?.id}, 'manual')`;
    await sql`insert into design_references (organization_id, project_id, title, url, requirement_id,
        approval_status) values (${orgId}, ${project.id}, ${`Card screens ${id}`}, 'https://figma.com/file/card',
        ${requirement.id}, 'approved')`;
    await sql`insert into qa_results (organization_id, project_id, task_id, requirement_id, title, test_status,
        result, tested_at) values (${orgId}, ${project.id}, ${merged.id}, ${requirement.id}, 'Visa accepted',
        'completed', 'passed', now())`;
    await sql`insert into approvals (organization_id, project_id, entity_type, entity_id, entity_version,
        approval_type, status, approver_id, decided_at, comment)
      values (${orgId}, ${project.id}, 'requirement', ${requirement.id}, 1, 'client', 'approved', ${userId},
        now(), 'Looks right')`;
  } finally {
    await sql.end({ timeout: 5 });
  }

  await page.reload();
  const step = (name: string) => chain.getByRole("link", { name: new RegExp(`^${name}`) });
  await expect(step("Design specification")).toContainText("Done");
  await expect(step("Tasks")).toContainText("Done");
  // The task without a Git link keeps the chain's branch and merged steps a gap.
  await expect(step("Branch / pull request")).toContainText("Gap");
  await expect(step("Merged")).toContainText("Gap");
  await expect(step("QA result")).toContainText("Done");
  await expect(step("Client acceptance")).toContainText("Done");
  await expect(page.getByText("2 gaps in the chain.")).toBeVisible();

  await expect(specification.getByRole("link", { name: `Card screens ${id}` })).toBeVisible();
  const rows = page.getByRole("table", { name: "Linked tasks and their delivery" }).getByRole("row");
  const mergedRow = rows.filter({ hasText: `Card form ${id}` });
  await expect(mergedRow.getByRole("link", { name: "#42" })).toBeVisible();
  await expect(mergedRow).toContainText("merged");
  await expect(mergedRow.getByText("Done")).toHaveCount(2);
  const missingRow = rows.filter({ hasText: `Receipt email ${id}` });
  await expect(missingRow.getByText("Gap")).toHaveCount(3);
  const qa = page.getByRole("region", { name: "QA result" });
  await expect(qa.getByText("Visa accepted")).toBeVisible();
  const client = page.getByRole("region", { name: "Client acceptance" });
  await expect(client.getByText("by Tess Trace")).toBeVisible();
  await expect(client.getByText("“Looks right”")).toBeVisible();

  // Linking the missing task's work closes the last gaps.
  await page.request.post(`/api/tasks/${missing.id}/links`, {
    data: { type: "pull_request", repository_id: await repoId(project.id, page), ref: "42" },
  });
  await page.reload();
  await expect(step("Branch / pull request")).toContainText("Done");
  await expect(step("Merged")).toContainText("Done");
  await expect(page.getByText("No gaps in the chain.")).toBeVisible();
});

async function repoId(projectId: string, page: import("@playwright/test").Page): Promise<string> {
  const repos = await (await page.request.get(`/api/projects/${projectId}/repositories`)).json();
  return repos.items[0].id as string;
}
