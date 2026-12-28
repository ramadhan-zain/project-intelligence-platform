// Developer view (T-076, FR-6.1) against the dev stack: assigned tasks with their pull request and delivery state,
// technical context (repositories), architecture documents, recent development activity, related requirements and
// technical decisions, each from the records an agent reads over MCP; "Connect Claude Code" creates a token and
// shows it with the MCP config once. Git records, requirements and decisions arrive through adapters and
// webhooks, so this test writes them as the owner role (`make test-e2e` loads infra/.env).
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

test("every FR-6.1 item is on the developer view, and Connect Claude Code shows a token once", async ({
  page,
}) => {
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL to write Git records, requirements and decisions");
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Dee Developer");
  await page.getByLabel("E-mail").fill(`dev-view-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Dev ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", {
      data: { organization_id: orgId, name: `Forge ${id}`, description: "Payments API and web app" },
    })
  ).json();
  const base = `/${slug}/p/${project.id}`;
  const mine = await (
    await page.request.post(`/api/projects/${project.id}/tasks`, {
      data: { title: `Retry declined cards ${id}`, status: "in_progress", assignee_id: session.user.id },
    })
  ).json();
  await page.request.post(`/api/projects/${project.id}/tasks`, { data: { title: `Someone else's ${id}` } });
  await page.request.post(`/api/projects/${project.id}/documents`, {
    data: { title: `Service architecture ${id}`, type: "architecture", content: "# Layers" },
  });

  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    const [repo] =
      await sql`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${orgId}, ${project.id}, 'github', ${`acme-${id}/payments`},
        ${`https://github.com/acme-${id}/payments`}, 'main') returning id`;
    const [pr] =
      await sql`insert into pull_requests (organization_id, project_id, repository_id, number, title,
        head_branch, base_branch, status, url)
      values (${orgId}, ${project.id}, ${repo?.id}, 42, 'Retry once', 'feature/retry', 'main', 'open',
        ${`https://github.com/acme-${id}/payments/pull/42`}) returning id`;
    await sql`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
      values (${orgId}, ${project.id}, ${mine.id}, ${pr?.id}, 'manual')`;
    await sql`insert into requirements (organization_id, project_id, code, title, description, status, version,
        approval_status)
      values (${orgId}, ${project.id}, 'REQ-7', ${`Card retries ${id}`}, 'Retry once', 'draft', 1, 'not_requested')`;
    const [integration] = await sql`insert into repository_integrations (organization_id, project_id,
        repository_id, adapter_type, adapter_version) values (${orgId}, ${project.id}, ${repo?.id}, 'markdown',
        '1.0.0') returning id`;
    await sql`insert into technical_decisions (organization_id, project_id, repository_id, integration_id,
        external_id, title, decision, context, origin, source_path, source_reference)
      values (${orgId}, ${project.id}, ${repo?.id}, ${integration?.id}, 'ADR-3', ${`Queue retries ${id}`}, 'Retries run on the queue',
        'Webhooks time out', 'repository', 'docs/adr/0003.md', 'docs/adr/0003.md')`;
  } finally {
    await sql.end({ timeout: 5 });
  }

  await page.goto(`${base}/developer`);
  await expect(page.getByRole("heading", { level: 1, name: "Developer" })).toBeVisible();

  const myTasks = page.getByRole("region", { name: "My tasks" });
  await expect(myTasks.getByRole("link", { name: `Retry declined cards ${id}` })).toBeVisible();
  await expect(myTasks.getByText(`Someone else's ${id}`)).toHaveCount(0);
  await expect(myTasks.getByRole("link", { name: "#42 Retry once" })).toBeVisible();
  await expect(myTasks.getByText("open", { exact: true })).toBeVisible();
  await expect(myTasks.getByText(/^delivery: /)).toBeVisible();

  const context = page.getByRole("region", { name: "Technical context" });
  await expect(context.getByText("Payments API and web app")).toBeVisible();
  await expect(context.getByText(`acme-${id}/payments`)).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Architecture documents" })
      .getByRole("link", { name: `Service architecture ${id}` }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Recent development activity" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Related requirements" }).getByText(`Card retries ${id}`),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Technical decisions" }).getByText(`Queue retries ${id}`),
  ).toBeVisible();

  // Connect Claude Code: a token and the MCP config, shown once.
  const connect = page.getByRole("region", { name: "Connect Claude Code" });
  await connect.getByLabel("Token name").fill(`Laptop ${id}`);
  await connect.getByRole("button", { name: "Create token" }).click();
  const token = connect.getByLabel("1. Export the token in your shell");
  await expect(token).toHaveValue(/^export PIP_MCP_TOKEN=pip_pat_/);
  await expect(
    connect.getByText(/claude mcp add --transport http --scope project pip http.*\/mcp/),
  ).toBeVisible();
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal shell variable the config names
  await expect(connect.getByText('"Authorization": "Bearer ${PIP_MCP_TOKEN}"')).toBeVisible();
  const plaintext = (await token.inputValue()).replace("export PIP_MCP_TOKEN=", "");
  const listed = await (await page.request.get(`/api/tokens?organization_id=${orgId}`)).json();
  expect(listed.items.map((t: { name: string }) => t.name)).toContain(`Laptop ${id}`);
  expect(JSON.stringify(listed)).not.toContain(plaintext);

  // Once: after Done (or a reload) the token is gone from the page.
  await connect.getByRole("button", { name: "Done" }).click();
  await expect(connect.getByText(plaintext)).toHaveCount(0);
  await expect(connect.getByRole("button", { name: "Create token" })).toBeVisible();
});
