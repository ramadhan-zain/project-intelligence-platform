// Activity timeline (T-075, FR-1.8, S-11) against the dev stack. Events arrive through intake (T-037, R2); until
// then this test writes one the way intake will, as the owner role, then makes a change the stream announces.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;

test("a new event shows behind the live banner, and filters go to the API and the URL", async ({ page }) => {
  test.skip(!ownerUrl, "needs DATABASE_MIGRATION_URL (make test-e2e loads infra/.env)");
  const id = randomUUID().slice(0, 8);
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Ada Activity");
  await page.getByLabel("E-mail").fill(`activity-${id}@example.test`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByLabel("Organization name").fill(`Activity ${id}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  const session = await (await page.request.get("/api/auth/session")).json();
  const orgId = session.memberships[0].organization.id as string;
  const slug = session.memberships[0].organization.slug as string;
  const project = await (
    await page.request.post("/api/projects", { data: { organization_id: orgId, name: `Timeline ${id}` } })
  ).json();

  await page.goto(`/${slug}/p/${project.id}/activity`);
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await expect(page.getByText("No events match.")).toBeVisible();
  await expect(page.getByText("Live")).toBeVisible();

  const sql = postgres(ownerUrl as string, { max: 1, onnotice: () => {} });
  try {
    await sql`insert into project_events (organization_id, project_id, event_type, schema_version, source_type,
        source_name, entity_type, entity_external_id, external_event_id, occurred_at, payload, payload_sha256)
      values (${orgId}, ${project.id}, 'note.added', 1, 'manual', 'operator', 'note', ${`NOTE-${id}`}, ${randomUUID()},
        now(), ${sql.json({ summary: `Deployed build ${id}` })}, ${"0".repeat(64)})`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  // Any change on the project's stream raises the banner; the list does not move by itself.
  expect(
    (await page.request.post(`/api/projects/${project.id}/tasks`, { data: { title: "Poke" } })).status(),
  ).toBe(201);
  await expect(page.getByText(/\d+ new events?/)).toBeVisible();
  await expect(page.getByText(`Deployed build ${id}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByText(`Deployed build ${id}`)).toBeVisible();
  await expect(page.getByText(`NOTE-${id}`)).toBeVisible();
  await expect(page.getByText("manual · operator")).toBeVisible();

  await page.getByLabel("Entity type").selectOption("task");
  await expect(page).toHaveURL(/entity_type=task/);
  await expect(page.getByText("No events match.")).toBeVisible();
  await page.getByLabel("Entity type").selectOption("note");
  await expect(page.getByText(`Deployed build ${id}`)).toBeVisible();
  await page.getByLabel("Source type").selectOption("agent");
  await expect(page).toHaveURL(/source_type=agent/);
  await expect(page.getByText("No events match.")).toBeVisible();
});
