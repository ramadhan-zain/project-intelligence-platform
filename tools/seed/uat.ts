// UAT data set (T-106, docs/uat/UAT.md): two organizations, a project shared between them, and two repositories with
// different layouts and task conventions, synchronized from the GitHub mock. Run on a fresh stack after
// `make dev-deps`: `make uat-seed`. It drives the API in-process (sign-up, invitations accepted from the captured
// mail, projects, members, repositories, tasks, documents, a token), connects the repositories through the GitHub
// App's installation webhook and runs their initial syncs over the mock, then adds through the owner role what has
// no API yet (requirements, the project share). It also writes the served repositories to `.uat/repos/`, which
// `make uat-mock` serves, so the running worker keeps reading the same repositories. Prints the logins and ids.
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { authConfigFromEnv, buildServer, CaptureMailer, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, withTenant } from "@pip/db";
import { githubReaderFactory } from "@pip/worker/providers/github";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, type SyncJobData } from "@pip/worker/sync";
import { createGithubMock } from "../github_mock/src/server.js";
import { FIXTURES_DIR, sign } from "../github_mock/src/webhook.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPOS = join(ROOT, ".uat", "repos");
const PASSWORD = "uat correct horse battery";

/** repo-b's own conventions (as the T-102 end-to-end test): checklist lines with status words after the dash. */
const REPO_B_CONFIG = `version: 1
platform:
  project_id: uat-checkout
  integration_id: uat-repo-b
repository:
  name: repo-b
  default_branch: main
tasks:
  source: markdown
  path: TASKS.md
  mapping:
    id_pattern: "WEB-\\\\d+"
    title: line
    status:
      Shipped: done
      Doing: in_progress
      Waiting for review: in_review
      Not started: todo
      Dropped: cancelled
`;

const PEOPLE = {
  owner: { name: "Olivia Owner", email: "olivia@acme.uat.test" },
  manager: { name: "Paul Manager", email: "paul@acme.uat.test", role: "manager" },
  developer: { name: "Dana Developer", email: "dana@acme.uat.test", role: "developer" },
  designer: { name: "Desi Designer", email: "desi@acme.uat.test", role: "designer" },
  qa: { name: "Quinn QA", email: "quinn@acme.uat.test", role: "qa" },
  viewer: { name: "Vic Viewer", email: "vic@acme.uat.test", role: "viewer" },
  client: { name: "Cleo Client", email: "cleo@globex.uat.test" },
} as const;
type Person = keyof typeof PEOPLE;

function fail(message: string): never {
  console.error(`uat-seed: ${message}`);
  process.exit(1);
}

const ownerUrl = process.env.DATABASE_MIGRATION_URL ?? fail("DATABASE_MIGRATION_URL is not set (infra/.env)");
const owner = createSql(ownerUrl);
const appSql = createSql();
const { db } = createDatabase(appSql);
const mailer = new CaptureMailer({ log: () => {} });
const webhookSecret = randomBytes(16).toString("hex");
const syncJobs: SyncJob[] = [];
const app = buildServer({
  checks: {},
  auth: { db, config: { ...authConfigFromEnv(), rateLimit: { windowSeconds: 60, max: 1000 } }, mailer },
  enqueueSync: async () => {},
  githubWebhooks: {
    db,
    secret: webhookSecret,
    enqueue: async () => {},
    enqueueSync: async (jobs) => {
      syncJobs.push(...jobs.map((j) => j.data));
    },
  },
});

type Res = Awaited<ReturnType<typeof app.inject>>;
const sessions: Partial<Record<Person, string>> = {};
const ids = {
  acme: "",
  globex: "",
  checkout: "",
  internal: "",
  runbookTask: "",
  blockingTask: "",
  checklistDocument: "",
};

async function call(
  as: Person,
  method: "GET" | "POST" | "PATCH",
  url: string,
  payload?: object,
): Promise<Res> {
  const res = await app.inject({
    method,
    url,
    cookies: { pip_session: sessions[as] as string },
    ...(payload ? { payload } : {}),
  });
  if (res.statusCode >= 300) fail(`${method} ${url} as ${as}: ${res.statusCode} ${res.body}`);
  return res;
}
const json = async (res: Promise<Res>) => (await res).json();
const cookieOf = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value as string;

async function signUp(who: Person, extra: { organization_name?: string; invitation_token?: string }) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: { name: PEOPLE[who].name, email: PEOPLE[who].email, password: PASSWORD, ...extra },
  });
  if (res.statusCode !== 201) fail(`sign-up of ${PEOPLE[who].email}: ${res.statusCode} ${res.body}`);
  sessions[who] = cookieOf(res);
  return res.json();
}

/** The organization owner invites `who`; they sign up with the link the mail carried (OQ-064). */
async function invite(who: Person) {
  await call("owner", "POST", `/api/organizations/${ids.acme}/invitations`, {
    email: PEOPLE[who].email,
    role: "member",
  });
  const mail = mailer.messages.findLast((m) => m.to === PEOPLE[who].email);
  const token = /\/invitations\/([^\s/?#]+)/.exec(mail?.text ?? "")?.[1];
  if (!token) fail(`no invitation link mailed to ${PEOPLE[who].email}`);
  await signUp(who, { invitation_token: decodeURIComponent(token) });
}

async function prepareRepositories() {
  await rm(REPOS, { recursive: true, force: true });
  await mkdir(REPOS, { recursive: true });
  const fixtures = join(ROOT, "tests", "fixtures", "repos");
  await cp(join(fixtures, "repo-a"), join(REPOS, "repo-a"), { recursive: true });
  await cp(join(fixtures, "repo-b"), join(REPOS, "repo-b"), { recursive: true });
  await writeFile(join(REPOS, "repo-b", ".project-sync.yaml"), REPO_B_CONFIG);
}

async function main() {
  const [existing] = await owner`select id from users where email = ${PEOPLE.owner.email}`;
  if (existing) {
    console.log(
      "uat-seed: the UAT data set is already there (olivia@acme.uat.test exists); `make clean` for a fresh one.",
    );
    return;
  }
  await prepareRepositories();
  const mock = createGithubMock({
    "pip-sample/repo-a": { folder: join(REPOS, "repo-a"), id: 700001 },
    "pip-sample/repo-b": { folder: join(REPOS, "repo-b"), id: 700002 },
  });
  const mockUrl = await mock.listen(0, "127.0.0.1");
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  try {
    // Organizations and people.
    const olivia = await signUp("owner", { organization_name: "Acme Software" });
    ids.acme = olivia.memberships[0].organization.id;
    for (const who of ["manager", "developer", "designer", "qa", "viewer"] as const) await invite(who);
    const cleo = await signUp("client", { organization_name: "Globex" });
    ids.globex = cleo.memberships[0].organization.id;
    const members = await json(call("owner", "GET", `/api/organizations/${ids.acme}/members?limit=100`));
    const userOf = (who: Person) =>
      (members.items as { user: { id: string; email: string } }[]).find(
        (m) => m.user.email === PEOPLE[who].email,
      )?.user.id as string;

    // Projects: Checkout (members only, two repositories, shared with Globex) and Internal tools.
    const checkout = await json(
      call("owner", "POST", "/api/projects", {
        organization_id: ids.acme,
        name: "Checkout",
        description: "Card payments and receipts for the web shop.",
        status: "active",
        visibility: "members",
        project_manager_id: userOf("manager"),
      }),
    );
    ids.checkout = checkout.id;
    const internal = await json(
      call("owner", "POST", "/api/projects", {
        organization_id: ids.acme,
        name: "Internal tools",
        status: "planned",
        visibility: "organization",
      }),
    );
    ids.internal = internal.id;
    for (const who of ["manager", "developer", "designer", "qa", "viewer"] as const) {
      await call("owner", "POST", `/api/projects/${ids.checkout}/members`, {
        user_id: userOf(who),
        role: PEOPLE[who].role,
      });
    }

    // Repositories, connected by the App's installation webhook, then synchronized over the mock.
    for (const name of ["pip-sample/repo-a", "pip-sample/repo-b"]) {
      await call("manager", "POST", `/api/projects/${ids.checkout}/repositories`, {
        provider: "github",
        external_id: name,
      });
    }
    const body = await readFile(join(FIXTURES_DIR, "installation_repositories.added.json"), "utf8");
    const installed = await fetch(`${base}/api/webhooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "installation_repositories",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": sign(body, webhookSecret),
      },
      body,
    });
    if (installed.status !== 202) fail(`installation webhook: ${installed.status} ${await installed.text()}`);
    const handler = createSyncJobHandler(githubReaderFactory({ apiUrl: mockUrl }), () => {});
    for (const data of syncJobs.filter((j) => j.organization_id === ids.acme)) {
      const tenant = { orgId: ids.acme, userId: null };
      await withTenant(db, tenant, (tx) =>
        handler({ job: { data }, tenant, tx } as unknown as JobContext<SyncJobData>),
      );
    }

    // Platform records next to the synced ones: a milestone, native tasks, a blocker, a comment, a document.
    const beta = await json(
      call("manager", "POST", `/api/projects/${ids.checkout}/milestones`, {
        name: "Beta",
        status: "active",
        target_date: "2027-03-31",
      }),
    );
    const runbook = await json(
      call("manager", "POST", `/api/projects/${ids.checkout}/tasks`, {
        title: "Write the payment runbook",
        description: "Steps for a failed capture, a refund and a chargeback.",
        status: "in_progress",
        priority: "high",
        assignee_id: userOf("developer"),
        milestone_id: beta.id,
      }),
    );
    ids.runbookTask = runbook.id;
    const synced = await json(call("manager", "GET", `/api/projects/${ids.checkout}/tasks?limit=100`));
    const blocker = (synced.items as { id: string; external_id: string | null; status: string }[]).find(
      (t) => t.external_id && t.status !== "done",
    );
    if (blocker) {
      await call("manager", "POST", `/api/tasks/${runbook.id}/dependencies`, {
        blocking_task_id: blocker.id,
      });
      ids.blockingTask = blocker.id;
    }
    await call("manager", "POST", `/api/tasks/${runbook.id}/comments`, {
      body: "Needs the refund flow from the payments team first.",
    });
    const checklist = await json(
      call("manager", "POST", `/api/projects/${ids.checkout}/documents`, {
        title: "Release checklist",
        type: "release_notes",
        content: "# Release checklist\n\n- Card payments smoke test\n- Receipt e-mail sent\n",
      }),
    );
    ids.checklistDocument = checklist.id;
    // Dana's private notes: only Dana (and the organization's owners and admins) read them (AC-19).
    await call("developer", "POST", `/api/projects/${ids.checkout}/documents`, {
      title: "Dana's scratch notes",
      type: "development_notes",
      visibility: "private",
      content: "Try the sandbox card 4000 0000 0000 0002 for a decline.",
    });

    // What has no API yet (R4): requirements with an approved version, and the project shared with Globex.
    const [req1] =
      await owner`insert into requirements (organization_id, project_id, code, title, description,
        acceptance_criteria, status, version, priority, approval_status, created_by)
      values (${ids.acme}, ${ids.checkout}, 'REQ-1', 'Pay by card', 'Visa and Mastercard, 3-D Secure.',
        'A test card is charged and a receipt is mailed.', 'approved', 2, 'high', 'approved', ${userOf("manager")})
      returning id`;
    await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
        description, acceptance_criteria, priority, status, approval_status, approved_by, approved_at, changed_by)
      values (${ids.acme}, ${ids.checkout}, ${req1?.id as string}, 1, 'Pay by card', 'Visa only.',
          'A test card is charged.', 'high', 'draft', 'not_requested', null, null, ${userOf("manager")}),
        (${ids.acme}, ${ids.checkout}, ${req1?.id as string}, 2, 'Pay by card', 'Visa and Mastercard, 3-D Secure.',
          'A test card is charged and a receipt is mailed.', 'high', 'approved', 'approved', ${userOf("owner")},
          now(), ${userOf("manager")})`;
    await owner`insert into requirements (organization_id, project_id, code, title, description,
        acceptance_criteria, status, version, approval_status, created_by)
      values (${ids.acme}, ${ids.checkout}, 'REQ-2', 'Retry a declined card', 'Retry once, then give up.',
        'A declined test card is retried exactly once.', 'draft', 1, 'not_requested', ${userOf("manager")})`;
    // A technical decision made on the platform, and a pull request for Dana's runbook task, for the developer view
    // (T-076, FR-6.1). PR #900 is the seed's own: AC-5's webhook pull request has another number.
    await owner`insert into technical_decisions (organization_id, project_id, external_id, title, decision,
        context, origin, author_id)
      values (${ids.acme}, ${ids.checkout}, 'DEC-1', 'Retry declined cards on the queue',
        'A declined capture is retried once by a queued job, never inside the request.',
        'Card webhooks time out after 10 s.', 'platform', ${userOf("manager")})`;
    const [repoA] = await owner`select id from repositories
      where project_id = ${ids.checkout} and external_id = 'pip-sample/repo-a'`;
    await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title, head_branch,
        base_branch, status, url)
      values (${ids.acme}, ${ids.checkout}, ${repoA?.id as string}, 900, 'Payment runbook', 'docs/payment-runbook',
        'main', 'open', 'https://github.com/pip-sample/repo-a/pull/900')`;
    await call("developer", "POST", `/api/tasks/${runbook.id}/links`, {
      type: "pull_request",
      repository_id: repoA?.id,
      ref: "900",
    });
    await owner`insert into project_shares (organization_id, project_id, shared_with_organization_id, permissions,
        created_by)
      values (${ids.acme}, ${ids.checkout}, ${ids.globex}, ${["task_visibility"]}, ${userOf("owner")})`;

    // Dana's API token for the MCP and REST context steps (shown once).
    const token = await json(
      call("developer", "POST", "/api/tokens", {
        organization_id: ids.acme,
        name: "UAT agent",
        scopes: ["read", "write"],
      }),
    );

    const counts = await owner`select
        (select count(*)::int from tasks where project_id = ${ids.checkout}) as tasks,
        (select count(*)::int from documents where project_id = ${ids.checkout}) as documents,
        (select count(*)::int from technical_decisions where project_id = ${ids.checkout}) as decisions`;
    console.log(`UAT data set ready (docs/uat/UAT.md).

Password for every login: ${PASSWORD}
${Object.entries(PEOPLE)
  .map(([key, p]) => `  ${p.email.padEnd(24)} ${p.name.padEnd(16)} ${key}`)
  .join("\n")}

Acme Software  ${ids.acme}
Globex         ${ids.globex}
Checkout       ${ids.checkout}  (members only; shared with Globex: task visibility)
Internal tools ${ids.internal}
Checkout holds ${counts[0]?.tasks} tasks, ${counts[0]?.documents} documents, ${counts[0]?.decisions} decisions.

Dana's API token (read, write), shown once:
  ${token.token}

Serve the same repositories to the running worker: make uat-mock (GITHUB_API_URL=http://localhost:8090).`);
  } finally {
    await app.close();
    await mock.close();
  }
}

try {
  await main();
} finally {
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
}
