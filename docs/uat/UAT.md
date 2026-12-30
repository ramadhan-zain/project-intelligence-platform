# User acceptance tests

One section per acceptance criterion of `PIP-dev-spec.md` §8. Run on the target host before acceptance
(and for changed ACs before each release, `RELEASE.md` §1). Fill **Result** with date, version, tester role,
pass / fail and notes. An AC whose feature is not delivered yet names the task that delivers it; its steps are
written against the same data set and run once that task is done.

## Setup (every section)

1. Fresh stack: `make clean && make dev-deps` (PostgreSQL, Redis, migrations). In `infra/.env` set
   `GITHUB_API_URL=http://localhost:8090` (the worker reads the mock; leave the GitHub App variables empty).
2. `make uat-seed` builds the data set (`tools/seed/uat.ts`) and prints the ids and Dana's API token. Keep the
   output: the token is shown once.
3. `make uat-mock` in a second terminal: the GitHub mock on `:8090`, serving the same two repositories.
4. `make dev` in a third terminal: web `http://localhost:3000`, API `http://localhost:3001`, MCP
   `http://localhost:3002/mcp`, worker. (With `make dev-up` everything is on `http://localhost:8088`.)

**Data set.** Password for every login: `uat correct horse battery`.

| Login | Who | Role |
|---|---|---|
| `olivia@acme.uat.test` | Olivia Owner | owner of *Acme Software* |
| `paul@acme.uat.test` | Paul Manager | member; manager and project manager of *Checkout* |
| `dana@acme.uat.test` | Dana Developer | member; developer on *Checkout*; holds the API token (read, write) |
| `desi@acme.uat.test` | Desi Designer | member; designer on *Checkout* |
| `quinn@acme.uat.test` | Quinn QA | member; QA on *Checkout* |
| `vic@acme.uat.test` | Vic Viewer | member; viewer on *Checkout* |
| `cleo@globex.uat.test` | Cleo Client | owner of *Globex*, the client organization |

*Checkout* (members only) holds `pip-sample/repo-a` (`src/`, `docs/`, `BACKLOG.md` with heading entries
`TASK-1`…`TASK-5`, `CLAUDE.md`) and `pip-sample/repo-b` (`app/`, `documentation/`, `TASKS.md` with checklist lines
`WEB-10`…`WEB-14`, `AGENTS.md`), both connected and synchronized; the native task *Write the payment runbook*
(Dana, milestone *Beta*, blocked by a synced task, one comment); the document *Release checklist* and Dana's
private *Dana's scratch notes*; requirements
`REQ-1` (approved version 2, version 1 kept) and `REQ-2` (draft). *Checkout* is shared with *Globex* with task
visibility only. *Internal tools* (organization-visible) is not shared.

**Shell helpers** for the API steps (`API=http://localhost:3001`; ids from the seed output):

```sh
API=http://localhost:3001; PW='uat correct horse battery'
signin() { curl -s -c "/tmp/uat-$1.jar" -H 'content-type: application/json' \
  -d "{\"email\":\"$1\",\"password\":\"$PW\"}" "$API/api/auth/sign-in" > /dev/null; }
as() { who=$1; shift; curl -s -b "/tmp/uat-$who.jar" "$@"; }   # as paul@acme.uat.test "$API/api/…"
TOKEN=pip_pat_…   # Dana's token from the seed output
```

## AC-1 — Two repositories with different directory structures can connect to the same project

* **Setup:** data set; signed in as Paul.
* **Steps:** open *Checkout* → *Settings* → *Repositories* (or
  `as paul@acme.uat.test "$API/api/projects/<checkout>/repositories"`).
* **Expected:** both `repo-a` and `repo-b` are listed with integration status *active* and a last sync time,
  although `repo-a` keeps tasks in `BACKLOG.md` and docs in `docs/`, and `repo-b` in `TASKS.md` and
  `documentation/`. Neither repository was changed for the platform.
* **Result:** not run

## AC-2 — Repositories can use different task management conventions

* **Setup:** data set; signed in as Paul.
* **Steps:** `as paul@acme.uat.test "$API/api/projects/<checkout>/tasks?limit=100&sort=title"`.
* **Expected:** `TASK-1`…`TASK-5` come from `repo-a`'s `BACKLOG.md` headings, `WEB-10`…`WEB-14` from `repo-b`'s
  `TASKS.md` checklist lines, each with `source.repository` and `source.path` of its own file, on one list.
* **Result:** not run

## AC-3 — Repository adapters can map external statuses to canonical statuses

* **Setup:** as AC-2.
* **Steps:** compare `status` with `original_status` in the AC-2 answer; open `repo-a`'s health
  (`as paul@acme.uat.test "$API/api/repositories/<repo-a id>/health"`).
* **Expected:** `repo-b`'s words map by its `.project-sync.yaml`: *Shipped* → `done`, *Doing* → `in_progress`,
  *Waiting for review* → `in_review`, *Not started* → `todo`, *Dropped* → `cancelled`; `repo-a`'s `completed` →
  `done`, `pending` → `todo`. `TASK-5`'s unmapped *on hold* shows as `todo`, keeps `original_status: on hold`,
  and the health's latest run lists the warning `unmapped_status` for it (OQ-102).
* **Result:** not run

## AC-4 — Documentation can be discovered without forcing repository restructuring

* **Setup:** as AC-2.
* **Steps:** open *Checkout* → *Docs* (or `as paul@acme.uat.test "$API/api/projects/<checkout>/documents"`).
* **Expected:** `repo-a`'s `docs/*.md` and `repo-b`'s `documentation/*.md` are listed by category, `CLAUDE.md`
  and `AGENTS.md` as agent instructions, each with its repository and path, next to the native *Release
  checklist*. No file was moved or renamed in either repository.
* **Result:** not run

## AC-5 — Git events update platform records automatically

* **Setup:** data set; stack running; `GITHUB_WEBHOOK_SECRET` in `infra/.env` (the API serves the webhook).
* **Steps:** `make mock-github-push`, then `make mock-github-pull_request.opened`; wait a few seconds; open
  *Checkout* → *Activity*.
* **Expected:** the push's commits and the pull request appear in the activity of `repo-a`, newest first, with
  their author, branch and link; a task named in a commit message or branch (`TASK-n`) lists the commit or
  pull request under its links (`GET /api/tasks/<id>/links`). Nobody did anything in the platform.
* **Result:** not run

## AC-6 — Duplicate events do not create duplicate tasks or activity

* **Setup:** after AC-5.
* **Steps:** `make mock-github-push` again (same delivery id), and once more; reload *Activity*; then
  `make mock-github-replay` (every fixture).
* **Expected:** the push shows once; no task, commit or pull request is listed twice; the webhook answered `202`
  each time (a duplicate is accepted and ignored, FR-9.6).
* **Result:** not run

## AC-7 — Repository synchronization can recover after temporary failures

* **Setup:** data set; stack running.
* **Steps:** stop the mock (`Ctrl-C` on `make uat-mock`) and request a full resync as Paul
  (`as paul@acme.uat.test -X POST "$API/api/repositories/<repo-a id>/sync"`); after a few seconds start
  `make uat-mock` again. Then stop Redis (`docker compose -f infra/compose.yml stop redis`), run
  `make mock-github-push`, start Redis again and wait up to 5 minutes.
* **Expected:** the resync fails while the mock is down, is retried, and succeeds once it is back (repository
  health: last run *succeeded*, same tasks and documents as before). The push sent while Redis was down is
  stored and processed by the recovery pass once Redis is back, exactly once (FR-3.20). Automated:
  `tests/integration/faults/` (T-105).
* **Result:** not run

## AC-8 — Platform records preserve original source references

* **Setup:** as AC-2.
* **Steps:** open `TASK-2` (`as paul@acme.uat.test "$API/api/tasks/<TASK-2 id>"`) and the document
  `docs/architecture.md`.
* **Expected:** each keeps its source: repository, path (`BACKLOG.md`, `docs/architecture.md`), reference
  (heading anchor), the commit it was read at, and a link to the file on GitHub.
* **Result:** not run

## AC-9 — PMs can see task status across connected repositories

* **Setup:** data set; signed in as Paul. The task board is T-073.
* **Steps:** `as paul@acme.uat.test "$API/api/projects/<checkout>/tasks/counts?group_by=repository"` and
  `…?group_by=status`; once T-073 is done, the task board of *Checkout*.
* **Expected:** counts per repository (`repo-a` 5, `repo-b` 5, *Platform* 1) and per canonical status across both;
  the board shows every task with its repository and canonical status, filterable by repository.
* **Result:** not run (board waits for T-073)

## AC-10 — PMs can identify blocked tasks

* **Setup:** as AC-9.
* **Steps:** `as paul@acme.uat.test "$API/api/projects/<checkout>/tasks?blocked=true"`; once T-073 is done, the
  board's *Blocked* filter.
* **Expected:** `TASK-4` (status *blocked* in `BACKLOG.md`) and *Write the payment runbook* (open blocker),
  each saying why: its status, or the blocking task.
* **Result:** not run (board waits for T-073)

## AC-11 — Requirement changes preserve their history

* **Setup:** data set (`REQ-1` versions 1 and 2). Screens: the project's *Requirements* (T-080).
* **Steps:** open `REQ-1`'s *History*; as Paul, on `REQ-1` (approved, so *Edit* is gone, T-081), *+ Propose change*
  with a new description and *Submit for decision*; *Approve* the change request; open the history again.
* **Expected:** version 1 (*Visa only*), version 2 (approved) and the new version 3, approved through the change
  request, each with its author and time; version 2 is unchanged and stays the requirement until the change
  request is approved; *made v3* on the change request opens the diff of 2 → 3, the description lines removed and
  added.
* **Result:** not run

## AC-12 — Requirements can be linked to implementation tasks

* **Setup:** data set (T-080).
* **Steps:** as Paul open `REQ-2` and *+ Link task* `TASK-2`; open `TASK-2` and `REQ-2`; with Dana's token call MCP
  `get_project_requirements` with `task_id` of `TASK-2`.
* **Expected:** each shows the other (`TASK-2`'s *Requirements* panel lists `REQ-2`); the MCP answer holds `REQ-2`
  with `related_by` containing `link`.
* **Result:** not run

## AC-13 — Project progress is calculated using transparent rules

* **Setup:** data set; signed in as Paul.
* **Steps:** `as paul@acme.uat.test "$API/api/projects/<checkout>/progress"`; mark a `todo` native task done and
  call it again. Once T-077 is done, the PM view's progress panel.
* **Expected:** the answer gives the percentage with the rule that produced it (counted statuses, excluded
  `cancelled`, the weights) and the counts behind it; one task done moves it by exactly what the rule says.
* **Result:** not run

## AC-14 — Claude Code can retrieve project context through MCP

* **Setup:** data set; Dana's token; Claude Code installed.
* **Steps:** add the server as `docs/integrations/mcp.md` §2 describes (URL `http://localhost:3002/mcp`,
  `PIP_MCP_TOKEN` = Dana's token); `claude mcp list`; ask Claude Code "Give me an overview of the Checkout
  project" with the project id.
* **Expected:** `pip` is connected with 13 tools; Claude Code calls `get_project_overview` and answers with the
  project's milestones, task counts, repositories and recent activity, each item with its source.
* **Result:** not run

## AC-15 — AI agents can retrieve repository-specific context

* **Setup:** as AC-14.
* **Steps:** ask for the context of `repo-a`, then of `repo-b` (`get_repository_context`, `include_content`).
  The same through REST: `curl -s -H "authorization: Bearer $TOKEN"
  "$API/api/projects/<checkout>/context/repositories/<repo-a id>?include_content=true"`.
* **Expected:** `repo-a`'s conventions are its `CLAUDE.md`, `repo-b`'s its `AGENTS.md`; documents, active tasks
  and activity are those of that repository only; REST and MCP give the same answer (T-066).
* **Result:** not run

## AC-16 — AI agents can publish structured progress updates

* **Setup:** as AC-14.
* **Steps:** ask Claude Code to set *Write the payment runbook* to `in_review` with a note, to publish progress
  "Runbook drafted" for it, and to set `TASK-2` to `done`.
* **Expected:** the runbook task is `in_review` with the note as a comment and an *Agent* mark; the progress is
  on the activity timeline as the agent's; `TASK-2` is refused with `source_owned` (its status belongs to
  `BACKLOG.md`); the audit log has each write with actor type `agent` (FR-8.2, FR-8.3).
* **Result:** not run

## AC-17 — AI-generated summaries are distinguishable from authoritative data

* **Setup:** after AC-16. Summaries themselves are T-090 (R5).
* **Steps:** as Paul open the runbook task (`GET /api/tasks/<id>`) and its history; call MCP
  `get_project_tasks`; accept the change (`as paul@acme.uat.test -X POST "$API/api/tasks/<id>/accept"`) and
  call both again. Once T-090 is done, open a generated summary.
* **Expected:** before acceptance the task carries `agent { changed_at, accepted_at: null }`, its history shows
  actor `agent`, and MCP gives it `agent_generated` provenance; after acceptance `accepted_by` is Paul and the
  provenance `authoritative`. A generated summary is labelled generated, with its inputs, and never replaces a
  task or document.
* **Result:** not run (summaries wait for T-090)

## AC-18 — Ordinary Git and task updates do not require LLM calls

* **Setup:** data set; no LLM provider key anywhere in `infra/.env`.
* **Steps:** run AC-5 (push, pull request), a full resync (AC-7) and a task update through the web.
* **Expected:** all succeed with no LLM configured; the worker log shows no LLM request. Automated:
  `tests/integration/worker/no-llm-sync.test.ts` (T-103).
* **Result:** not run

## AC-19 — Context retrieval respects user and organization permissions

* **Setup:** data set; sessions for Vic and Cleo (`signin vic@acme.uat.test`, `signin cleo@globex.uat.test`);
  Dana's token.
* **Steps:** as Vic and with Dana's token call `…/context/overview` of *Checkout* (REST, or MCP
  `get_project_overview`), list `GET /api/projects/<checkout>/documents`, and fetch *Dana's scratch notes* by id
  (`…/context/documents/<id>`, MCP `get_document`); as Cleo call `…/context/overview` of *Checkout* and of
  *Internal tools*; with Dana's token call MCP `get_project_overview` with an id of another organization.
* **Expected:** both read the overview; only Dana's document list holds *Dana's scratch notes*, and fetching it
  answers Dana its content and Vic `404`. Cleo gets `404` for both projects: the context routes and MCP serve members of
  Acme only; Cleo reads *Checkout* through the client portal (AC-23, OQ-169). Dana's token never reaches
  another organization (`not_found`). Automated: `tests/integration/security/isolation.test.ts` (T-101).
* **Result:** not run

## AC-20 — PMs can access a project dashboard without Git access

* **Setup:** data set; Paul has no GitHub account linked.
* **Steps:** sign in as Paul at `http://localhost:3000`; open *Checkout* → *Overview*; once T-073 is done, the
  task board.
* **Expected:** status, milestones, task counts, repositories and recent activity are on the overview without
  any GitHub sign-in or repository access.
* **Result:** not run (board waits for T-073)

## AC-21 — Designers can publish and review design references

* **Setup:** data set; signed in as Desi. Delivered by T-083 (R4).
* **Steps:** as Desi open *Design*, *New design reference* with a Figma URL for `REQ-1`, then *Ask for review*; as
  Paul open `REQ-1`, follow the reference under *Design references*, leave feedback and *Approve design* with a
  comment; as Vic open the same reference.
* **Expected:** the reference is listed on `REQ-1` with its author; Paul's feedback and decision show in
  *Feedback* and *Review history*, and the audit log has `design_reference.approved`; Vic sees it all but has no
  *Edit*, *Ask for review* or feedback box.
* **Result:** not run

## AC-22 — QA can access acceptance criteria and record test results

* **Setup:** data set. Screens: the project's *QA* (T-084, R4).
* **Steps:** as Paul create the task *Card payment* with status *in review* and link it to `REQ-1` from the
  requirement's *Tasks*; as Quinn open *QA*, find *Card payment* under *Ready for testing*, read `REQ-1`'s
  acceptance criteria and *Record result* *passed* against `REQ-1`; from the task's *QA results* record a second result
  *failed* and *File bug* on it; as Vic open *QA*.
* **Expected:** Quinn sees the criteria of the approved version 2, marked approved; the passed result takes the
  task off the queue and the failed one puts it back; each result is stored with its time and tester and shows on
  `REQ-1` and the task; the failure is marked *regression*, and the bug is a task of type `bug` linked to `REQ-1`
  whose *Found by* names the failed result; Vic sees it all but has no *Record result* or *File bug*.
* **Result:** not run

## AC-23 — Clients can view explicitly shared project information

* **Setup:** data set (*Checkout* shared with Globex, task visibility).
* **Steps:** sign in as Cleo; on Globex's projects page open *Checkout* under *Shared with Globex*; then open
  `/<globex slug>/p/<checkout>/board` and `GET /api/projects/<checkout>/activity` as Cleo.
* **Expected:** the portal shows *Checkout*'s overview, milestones, completed and upcoming tasks, change requests
  past draft, approvals asked of Globex and release notes, says documents are not part of the share, and holds no
  repository, commit, pull request, requirement or member; *Internal tools* is not listed; the internal board and
  activity answer `404`. Automated: `tests/integration/security/sharing.test.ts`, `tests/e2e/client-portal.spec.ts`.
* **Result:** not run

## AC-24 — Clients can submit approvals and change requests

* **Setup:** data set; as Paul add *Approvals* to the *Checkout* share with Globex (project settings, *Sharing*).
  Delivered by T-081 (R4).
* **Steps:** as Paul open `REQ-2` and *Ask client to approve*; as Cleo open *Checkout* in the portal, *Review*
  `REQ-2` under *Pending approvals* and *Approve* it with a comment; as Cleo *+ Request a change* "Retry twice"
  against `REQ-1` with new acceptance criteria and send it; as Paul open `REQ-1`.
* **Expected:** the approval is stored with Cleo as approver and the change request (`CR-n`, *raised by the
  client*, submitted) with Cleo as author, both in Acme's audit log with Cleo as actor (`approval.approved`,
  `change_request.created`, `change_request.submitted`); Paul sees the change request on `REQ-1` with *Approve* and
  *Reject*; `REQ-1` does not change until Paul approves it, which makes its next version, approved. With the share
  back to *Tasks* only, Cleo has no *Review* decision and no *Request a change*, and the API answers `403`.
* **Result:** not run

## AC-25 — Management can view authorized cross-project reports

* **Setup:** data set. Delivered by T-094 (R5).
* **Steps:** as Olivia open the organization report; as Vic open it.
* **Expected:** Olivia sees *Checkout* and *Internal tools* side by side; Vic sees only what Vic may read.
* **Result:** not run — waits for T-094

## AC-26 — Organization isolation is enforced

* **Setup:** data set; sessions for Cleo and Dana.
* **Steps:** as Cleo call `GET /api/projects/<internal tools>`, `GET /api/organizations/<acme>/members`,
  `GET /api/documents/<release checklist>`; as Dana call `GET /api/organizations/<globex>`; with Dana's token
  call `GET /api/projects?organization_id=<globex>` and MCP `get_document` with the checklist id from Cleo's
  side.
* **Expected:** every call answers `404` (`not_found` over MCP), never data and never `403` that would confirm the
  record exists. Automated: `tests/integration/security/isolation.test.ts` (T-101).
* **Result:** not run

## AC-27 — Cross-organization sharing requires explicit authorization

* **Setup:** data set.
* **Steps:** as Cleo open `/api/portal/projects/<internal tools>` (never shared); as Dana try
  `POST /api/projects/<checkout>/shares`; as Olivia, in *Internal tools* → Settings → Sharing, share it with
  `globex` choosing *Documents*; as Cleo open it; as Olivia check the audit log (`action=project_share.created`).
* **Expected:** `404` for Cleo before the share, `403` for Dana (only owners, admins and the project's managers
  share); after Olivia's grant Cleo sees *Internal tools* with its shared documents only, and the audit log names
  Olivia, Globex and the permissions.
* **Result:** not run

## AC-28 — Revoked permissions take effect across API and MCP

* **Setup:** data set; Dana's token in Claude Code (AC-14).
* **Steps:** as Olivia suspend Dana (`PATCH /api/organizations/<acme>/members/<Dana's membership id>`
  `{"status":"suspended"}`); call any MCP tool and `GET /api/projects/<checkout>/context/tasks` with the token;
  reactivate Dana; then revoke the token (`DELETE /api/tokens/<id>` as Dana) and call again. Then, with Cleo's
  portal open on *Checkout*, revoke Globex's share as Olivia (Settings → Sharing → *Revoke*) and reload Cleo's page.
* **Expected:** while suspended and after revocation every call answers `401` (MCP and REST alike), on the very
  next request; after reactivation the token works again until it is revoked. After the share is revoked Cleo's
  next load says *Checkout* is not shared, her live stream ends at the next change, and *Checkout* leaves Globex's
  list.
* **Result:** not run

## AC-29 — Integration secrets are protected

* **Setup:** data set.
* **Steps:** as Olivia call `GET /api/projects/<checkout>/repositories` and `GET /api/repositories/<id>/health`;
  read the audit log; in PostgreSQL `select * from integration_secrets` as the owner, and as the app role without
  a tenant.
* **Expected:** no API answer or audit entry holds a secret, token or key; the table holds ciphertext only, and the
  app role sees no row without its organization; `make db-rotate-secrets` re-encrypts without changing what
  the API shows (FR-10.6, OQ-046).
* **Result:** not run

## AC-30 — All sensitive write operations are auditable

* **Setup:** data set; as Olivia make Quinn an admin first
  (`PATCH /api/organizations/<acme>/members/<Quinn's membership id>` `{"role":"admin"}`).
* **Steps:** as Quinn: change Vic's role, suspend and reactivate Vic; invite an e-mail, resend and revoke it;
  create a project, add Vic to it and register a repository. As Dana's token run AC-16's agent writes. Then
  call `GET /api/organizations/<acme>/audit-log` as Olivia, as Quinn and as Vic.
* **Expected:** Olivia and Quinn get one entry per change, newest first, each naming the actor (user or agent),
  action, target, before / after and time; filtering by `action` or `from` / `to` narrows the list; no entry
  holds a token, secret or link. Vic gets `403 forbidden`.
* **Result:** not run
