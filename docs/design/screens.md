# R1 screens, flows and REST needs

**Task:** T-069 · **Status:** draft for review (2026-12-17) · **Wireframes:** [`wireframes/index.html`](wireframes/index.html)

This document is the design input for T-012 (REST base contract), T-030–T-036 (APIs) and T-070–T-078 (UI).
Roles follow the proposed matrix in `ARCHITECTURE.md` §6 (OQ-007, assumed); the progress rule follows OQ-006
(assumed). Neither is decided here; screens show what the matrix allows and fall back to read-only.

## 1. Scope

| In R1 (designed here) | Room left in the shell, not designed |
|---|---|
| Shell and organization / project switcher, sign-in, sign-up, invitation acceptance, organization admin, project list, project settings and members, repositories and sync status, task board (list and Kanban), task detail, documents (list, viewer, editor, versions and diff), activity timeline, PM overview (progress), Gantt | Developer view (T-076, R3), requirements and change requests (R4), approvals, QA, designer view (R4), client portal (T-082, R4), management view (T-088), notifications (T-086), API tokens page (T-062, R3) |

Shell navigation reserves a "Views" group in the project sidebar: R1 fills it with *Overview*, *Board*,
*Gantt*; later releases add *Developer*, *Design*, *QA*. Organization level reserves *Reports* and
*Portfolio* slots (management, R4). The user menu reserves *API tokens* (R3).

### Routes (web)

| Route | Screen |
|---|---|
| `/sign-in`, `/sign-up` | S-02 |
| `/invitations/:token` | S-03 |
| `/:orgSlug` | S-05 project list |
| `/:orgSlug/settings`, `/:orgSlug/settings/members` | S-04 |
| `/:orgSlug/management` | S-14 management view |
| `/:orgSlug/reports` | S-15 reports across projects |
| `/:orgSlug/p/:projectId` | redirects to `/overview` |
| `/:orgSlug/p/:projectId/overview` | S-12 |
| `/:orgSlug/p/:projectId/board?view=list\|kanban` | S-08 |
| `/:orgSlug/p/:projectId/tasks/:taskId` | S-09 (also opens as a side sheet over the board) |
| `/:orgSlug/p/:projectId/gantt` | S-13 |
| `/:orgSlug/p/:projectId/docs`, `…/docs/:docId`, `…/docs/:docId/edit`, `…/docs/:docId/versions` | S-10 |
| `/:orgSlug/p/:projectId/activity` | S-11 |
| `/:orgSlug/p/:projectId/settings`, `…/settings/members`, `…/settings/repositories` | S-06, S-07 |
| `/:orgSlug/p/:projectId/settings/documentation` | S-07a |
| `/:orgSlug/p/:projectId/settings/task-trackers` | S-07b |

Filters, sort and view live in the query string so a view can be linked and survives reload.

## 2. Provenance and authority markers (BR-002, BR-012, BR-013, FR-2.14)

One vocabulary everywhere: board cards, task detail, documents, decisions, the timeline.

| Marker | Means | Shown as | Where |
|---|---|---|---|
| **Source badge** | Record is owned by an external source (adapter / Git provider) | Outline badge with provider icon + repository name, e.g. `⎇ api-repo` ; links to `source_url` | Card corner, task header, document header, timeline row |
| **Platform** | Record is platform-native, fully editable on the platform | No badge (default state); task detail says "Platform task" under *Source* | — |
| **Locked field** | Field is owned by the source; the platform refuses edits (FR-8.3) | Lock icon left of the value; control rendered read-only; tooltip: "Owned by `<source>` · edit in `<source_path>`" + link | Task detail fields, Kanban card (drag disabled, lock on hover) |
| **Original status** | The source's own status value next to the canonical one | Canonical status pill + muted text `orig: "In QA"` | Card (if differs), task detail |
| **Agent** | Created by an AI agent through MCP/REST, not yet accepted by a person (BR-012, OQ-050) | Solid violet badge `Agent`; *Accept* button for members with write access; after accept the badge becomes muted `Agent · accepted by <name>` | Card, task detail, comments, documents (`origin = agent`), decisions |
| **Generated** | Derived content produced by the platform or an LLM; never authoritative (BR-003, BR-013) | Dashed-outline violet badge `Generated · <generator>`; content sits on a hatched panel with the note "Derived from … — not a source document" | Documents (`origin = generated`), later summaries |
| **Stale source** | Source copy is older than the last sync attempt or the integration is in `error` | Amber dot on the source badge; tooltip with last sync time | Card, task detail, document header |

Rules: markers are text + icon, never colour alone (contrast and colour-blind safe). A locked field never
disappears; it is shown read-only with the reason. Generated content is never shown in the same panel
style as authoritative content.

## 3. Design system

### Tokens

CSS variables in the shadcn/ui convention (`--background`, `--foreground`, …) so components pick them up;
Tailwind theme maps to them. Light theme in R1; dark theme values are reserved under the same names.

| Group | Token | Value | Use |
|---|---|---|---|
| Colour · base | `--background` | `#FBFBFA` | page |
| | `--foreground` | `#1C1D1F` | body text |
| | `--muted` / `--muted-foreground` | `#F1F1EF` / `#5F6368` | panels, secondary text |
| | `--border` / `--input` | `#E2E2DE` | lines, inputs |
| | `--card` | `#FFFFFF` | cards, sheets |
| Colour · brand | `--primary` / `--primary-foreground` | `#2B4C7E` / `#FFFFFF` | primary actions, focus ring, selection |
| | `--ring` | `#2B4C7E` | focus |
| | `--destructive` | `#B3261E` | delete, error |
| Colour · status | `--status-backlog` | `#8A8F98` | canonical status pills, Kanban column heads |
| | `--status-todo` | `#5B6B82` | |
| | `--status-in-progress` | `#2F6FDB` | |
| | `--status-in-review` | `#8A5CD1` | |
| | `--status-blocked` | `#C2410C` | blocked also gets a ⛔ icon and "Blocked" text |
| | `--status-done` | `#2E7D4F` | |
| | `--status-cancelled` | `#A1A1A1` | strike-through title |
| Colour · provenance | `--prov-source` | `#4A5568` | source badge outline |
| | `--prov-agent` | `#6D28D9` | Agent badge |
| | `--prov-generated` | `#7C3AED` (dashed) | Generated badge, hatched panel |
| | `--prov-stale` | `#B7791F` | stale dot, sync warnings |
| Colour · integration | `pending` / `active` / `paused` / `error` | grey / green / amber / red, each with text label | repository health |
| Type | `--font-sans` | "IBM Plex Sans", system-ui | UI |
| | `--font-mono` | "IBM Plex Mono", ui-monospace | ids, commits, paths, `external_id` |
| | scale | 12 / 13 / 14 (body) / 16 / 20 / 24 / 30 px; line-height 1.45 body, 1.2 headings | |
| | weights | 400, 500 (labels), 600 (headings) | |
| Spacing | `--space-*` | 4 px base: 4, 8, 12, 16, 24, 32, 48 | Tailwind `1, 2, 3, 4, 6, 8, 12` |
| Radius | `--radius` | 6 px (inputs, buttons, cards); `sm` 4 px (badges, pills); `full` (avatars) | |
| Density | row height | 36 px table rows, 32 px compact (timeline) | |
| Layout | sidebar | 240 px (collapsible to 56 px); content max 1280 px; task sheet 560 px | |

### shadcn/ui components

| Component | Used for |
|---|---|
| `Sidebar`, `Breadcrumb`, `DropdownMenu`, `Avatar` | shell, user menu |
| `Command` + `Popover` | organization / project switcher, assignee and label pickers, ⌘K |
| `Button`, `Input`, `Textarea`, `Label`, `Form` (react-hook-form + zod from `@pip/contracts`) | all forms |
| `Card` | sign-in, project list, PM tiles, Kanban cards |
| `Table` (+ TanStack Table) | members, repositories, task list view, documents, versions |
| `Tabs` | board list/Kanban, document Write/Preview, task detail sections |
| `Badge` | status pills, source / Agent / Generated markers |
| `Select`, `Checkbox`, `Calendar` + `Popover` (date picker) | filters, task fields |
| `Sheet` | task detail over the board |
| `Dialog`, `AlertDialog` | invite member, register repository, restore version, remove member |
| `Tooltip`, `HoverCard` | lock reasons, provenance details, progress inputs |
| `Skeleton` | loading states |
| `Alert` | error and empty states, integration errors |
| `Sonner` (toast) | action results, "n new events" |
| `Progress` | progress bars on project list and overview |
| `ScrollArea` | Kanban columns, timeline |
| `Separator`, `Collapsible`, `Accordion` | history groups, "How this is counted" panel |

Outside shadcn/ui: drag and drop `@dnd-kit` (Kanban), Gantt drawn as SVG in-house (no library chosen;
T-078 decides), Markdown render `react-markdown` + `remark-gfm`, diff `diff` (jsdiff, line mode).
Icons: `lucide-react`.

## 4. Flows

### F-1 Sign-in → project list → project → board → task detail

```mermaid
flowchart LR
  A[/sign-in/] -->|email + password or GitHub| B{memberships}
  B -->|none active| N[No organization page:<br/>ask for an invitation]
  B -->|one org| C[/:org project list/]
  B -->|several| C2[last used org] --> C
  C -->|open project| D[/p/:id/overview/]
  D -->|sidebar Board| E[/board?view=list/]
  E -->|tab| E2[/board?view=kanban/]
  E -->|click row| F[task sheet over board]
  E2 -->|click card| F
  F -->|expand| G[/tasks/:taskId full page/]
  E2 -->|drag card| H{platform owns status?}
  H -->|yes| I[PATCH status, optimistic] --> E2
  H -->|no| J[drop refused, lock toast<br/>'Status owned by source']
```

### F-2 Invitation acceptance

```mermaid
flowchart LR
  A[Admin: Members → Invite<br/>email + role] --> B[e-mail with link<br/>/invitations/:token]
  B --> C{token valid?}
  C -->|expired / revoked / used| X[Invitation not valid page<br/>ask admin to resend]
  C -->|valid| D{signed in?}
  D -->|no, account exists| E[sign in, email pre-filled] --> F
  D -->|no, new user| G[sign up: name, password<br/>email fixed from invitation] --> F
  D -->|yes, same email| F[Accept card: org name,<br/>inviter, role → Accept / Decline]
  D -->|yes, other email| W[Wrong account notice:<br/>sign out and continue]
  F -->|Accept| H[membership active] --> I[/:org project list/]
  F -->|Decline| Y[invitation declined]
```

First sign-up without an invitation creates an organization (OQ-028): S-02 *Sign up* asks for name,
e-mail, password and organization name.

### F-3 Repository registration and sync status

```mermaid
flowchart LR
  A[Project settings →<br/>Repositories] --> B[Register repository dialog:<br/>provider, URL, default branch]
  B -->|validate| C{URL parsed,<br/>not registered?}
  C -->|no| B
  C -->|yes| D[row added<br/>status: pending]
  D -->|R2: integration configured| E[initial sync running<br/>progress + last event]
  E --> F{result}
  F -->|ok| G[active · last synced 2 min ago]
  F -->|errors| H[error · n failed events<br/>Diagnostics panel]
  H -->|fix and| R[Full resync button] --> E
  G -->|manager| R
```

R1 has registration only; integrations and sync arrive in R2 (T-052–T-054), so an R1 row stays
`pending` with the note "Sync starts when the GitHub integration is connected (R2)".

## 5. Screens

Roles abbreviations: **O/A** owner/admin, **M** manager, **D** developer, **Ds** designer, **Q** qa,
**V** viewer. "All project roles" = M, D, Ds, Q, V (+ O/A, who see every project).
Pagination is cursor based (`?cursor=&limit=`, response `{ items, next_cursor }`); the sizes below are the
default `limit`.

### S-01 Shell and switcher · T-070 · [wireframe](wireframes/01-shell.html)

| | |
|---|---|
| Roles | every signed-in user |
| Purpose | frame every page; move between organizations and projects |
| Data | current user (name, avatar), memberships (org name, slug, role), projects of the current org the user can read (name, status), SSE connection state |
| Actions | switch org (⌘K / switcher), switch project, sign out, open user menu; collapse sidebar |
| Filters / sort / pagination | switcher search by name; projects sorted by last visited then name; all projects of the org loaded (≤ 100, search beyond) |
| SSE | opens one `EventSource` per open project (`/api/events/stream?project_id=`); shows "Live" / "Reconnecting…" dot in the top bar; no data refresh of its own |

### S-02 Sign-in and sign-up · T-070, T-030 · [wireframe](wireframes/02-sign-in.html)

| | |
|---|---|
| Roles | anonymous |
| Purpose | authenticate (OQ-002); first sign-up creates an organization (OQ-028) |
| Data | none before submit; error codes (`invalid_credentials`, `email_taken`, `rate_limited`) |
| Actions | sign in with e-mail + password, sign in with GitHub, sign up (name, e-mail, password, organization name), forgot password (link; flow is T-119's, OQ-065) |
| Filters / sort / pagination | — |
| SSE | — |

### S-03 Invitation acceptance · T-070, T-030 · [wireframe](wireframes/03-invitation.html)

| | |
|---|---|
| Roles | anonymous or signed in (invitee) |
| Purpose | join an organization through an e-mailed link |
| Data | invitation: organization name, inviter name, role, invited e-mail, expiry, state (`pending`, `expired`, `revoked`, `accepted`) |
| Actions | accept, decline, sign in / sign up inline, switch account |
| Filters / sort / pagination | — |
| SSE | — |

### S-04 Organization admin · T-071, T-031 · [wireframe](wireframes/04-org-admin.html)

| | |
|---|---|
| Roles | O/A edit; member: no access (link hidden, route shows 403 page) |
| Purpose | organization settings, members and invitations (FR-1.1, FR-1.2) |
| Data | organization (name, slug, created_at, settings); members (user name, e-mail, avatar, role, status, joined_at); pending invitations (e-mail, role, invited by, sent_at, expires_at) |
| Actions | edit name / slug; invite (e-mail, role); resend / revoke invitation; change member role; suspend / reactivate; remove member (confirm). Last owner cannot be demoted or removed (button disabled with reason) |
| Filters / sort / pagination | members: search name/e-mail, filter role, filter status; sort name, role, joined; 50 per page. Invitations: all pending (≤ 100) |
| SSE | — (refetch after own actions) |

### S-05 Project list · T-072, T-032 · [wireframe](wireframes/05-projects.html)

| | |
|---|---|
| Roles | all members see projects they can read (`visibility = organization` or member); O/A and anyone with "create project" (OQ-007: O/A) see *New project* |
| Purpose | find and open a project |
| Data | per project: name, description (1 line), status, project manager, target date, my role, repository count, open / blocked task counts, progress % with rule name (OQ-006), last activity time |
| Actions | open, create project (dialog: name, description, PM, start / target date, visibility), filter |
| Filters / sort / pagination | search name; status (default excludes `archived`); "my projects"; sort last activity (default), name, target date; 50 per page |
| SSE | — (list is not subscribed; counts refresh on focus) |

### S-06 Project settings and members · T-072, T-032 · [wireframe](wireframes/06-project-settings.html)

| | |
|---|---|
| Roles | O/A, M edit; others read general info only |
| Purpose | project fields (FR-1.3), project members (FR-1.4), progress rule (FR-6.7) |
| Data | project (name, description, status, visibility, PM, start / target date); members (user, role, permissions); progress rule (name, options) |
| Actions | edit project; add member (pick org member + role); change role; remove member; choose progress rule (count / priority-weighted, OQ-006); archive project |
| Filters / sort / pagination | members: search, filter role; all members loaded (≤ 100) |
| SSE | — |

### S-07 Repositories and sync status · T-072, T-033, T-054 · [wireframe](wireframes/07-repositories.html)

| | |
|---|---|
| Roles | O/A manage integration (R2); M register / remove repository; others read |
| Purpose | register repositories (FR-1.6, FR-1.7), see integration health and diagnostics (FR-3.19), trigger full resync |
| Data | per repository: provider, `external_id` (owner/name), URL, default branch, integration status, last synced at; R2 diagnostics: adapter type + version, sync mode, last run (started, finished, applied / skipped / conflict / failed counts), recent errors (time, event id, reason), dead-letter count |
| Actions | register (dialog), edit default branch, remove (confirm; says what happens to synced records), R2: connect integration, full resync, open diagnostics |
| Filters / sort / pagination | all repositories of the project (≤ 100); diagnostics errors 20 per page |
| SSE | no change type exists for integration status (FR-9.13 list); R1 has nothing to refresh. R2: poll `/health` every 30 s while a sync runs, or add `integration.changed` to the SSE contract (T-054 decides) |

### S-07a Documentation sources · T-125, T-097

| | |
|---|---|
| Roles | O/A, M only; others see that only they manage sources |
| Purpose | external documentation services as documentation sources (FR-11.7, OQ-175) |
| Data | per Notion source: name, how many pages and databases it reads, status (not read yet / reading / error) with the last error, last read time; never its token |
| Actions | add (dialog: name, integration token write-only, pages and databases as links or ids one per line, categories per parent id); remove (confirm: its documents stay) |
| Filters / sort / pagination | all sources of the project, oldest first |
| SSE | — (the job reads every 15 minutes; the list refreshes on focus) |

### S-07b Task trackers · T-127, T-124, T-128

| | |
|---|---|
| Roles | O/A, M only; others see that only they manage task trackers |
| Purpose | the project's Linear and Jira credentials that repositories with `tasks.source: linear` / `jira` are read with (FR-13.1, OQ-188), and the webhook that syncs a change at once (FR-3.16, OQ-189) |
| Data | per tracker (Linear, Jira, always both rows): credentials set or not, Jira's site and account email, when they changed, webhook on or off; never a token or secret |
| Actions | set / replace (dialog: Linear API key; Jira site, email, API token; write-only); webhook (dialog: the URL to register, signing secret write-only, turn off); remove (confirm: the tasks already read stay, the next sync reports the credentials missing) |
| Filters / sort / pagination | — (two rows) |
| SSE | — |

### S-08 Task board · T-073, T-034 · wireframes: [list](wireframes/08-board-list.html) · [Kanban](wireframes/08-board-kanban.html) · [states](wireframes/08-board-states.html)

| | |
|---|---|
| Roles | all project roles read (AC-20, no Git access needed); M, D, Ds, Q write; V read-only (no drag, no *New task*) |
| Purpose | cross-repository task status (AC-9), spot blocked tasks (AC-10), list and Kanban views (FR-5.12, D-006) |
| Data | per task: title, type, canonical status, original status (if differs), priority, labels, assignee (name, avatar), milestone, due date, source badge (repository / platform), external id, blocked flag + blocked-by count, comment count, Agent marker, `editable_fields` (decides drag and inline edit), updated at. Column / list totals per status |
| Actions | switch view; *New task* (platform task; dialog: title, status, priority, assignee, labels, milestone, start / due date); drag card between columns (only when `status` in `editable_fields`, else drop refused with lock reason); inline assignee / priority change on list rows where editable; open detail sheet; save filter set in URL |
| Filters / sort / pagination | filters: search title / external id, status (list only), assignee (incl. "me", "unassigned"), repository / source, milestone, priority, label, type, blocked only, Agent only; sort (list): updated (default), due date, priority, title, status; list 50 per page (≤ 100); Kanban 50 per column with "Load more" (OQ-047), column header shows total |
| States | empty project ("No tasks yet" + *New task* / *Register repository*), empty filter result ("No tasks match" + clear filters), loading (skeleton rows / cards), error (Alert with retry + error code), partial (one column failed: inline error in that column) |
| SSE | `task.changed` → refetch the affected task; if it moved columns, move the card; if it no longer matches filters, fade it out. `milestone.changed` → refresh milestone filter labels. Own optimistic edits reconcile by `version` |

### S-09 Task detail · T-073, T-034, T-043 · wireframes: [detail](wireframes/09-task-detail.html) · [states](wireframes/09-task-detail-states.html)

| | |
|---|---|
| Roles | all project roles read; M, D, Ds, Q edit platform-owned fields, comment, add dependencies, accept Agent content; V read only |
| Purpose | everything about one task: status (canonical + original), source and provenance, Git links, history, comments, dependencies and blocked state (FR-5.1–5.5, FR-2.14) |
| Data | all task fields; provenance (source type, repository, `source_path`, `source_reference`, `source_version` / commit, `source_url`, `source_updated_at`); per-field ownership (`source` / `platform`) with reason; dependencies (blocking and blocked-by: title, status, external id); Git activity (R2: PRs with status, branch, author; commits with sha and message; how linked: convention / manual, OQ-048); history (version, time, actor and actor type, changed fields with before → after); comments (author, Agent marker, body Markdown, time); created via + accepted by (OQ-050) |
| Actions | edit platform-owned fields (title, description, status, priority, assignee, labels, milestone, start / due date); add / remove dependency (task picker); comment; accept Agent task or comment; copy link; open at source; R2: link PR / commit manually (FR-4.7) |
| Filters / sort / pagination | history newest first, 50 per page; comments oldest first, 50 per page; dependencies all |
| States | loading (skeleton header + fields), not found / no access (same 404 page, no existence leak), error (Alert + retry), stale write (409 version conflict → "Changed by `<name>` while you edited" with reload / keep mine), source-owned refusal (422 `source_owned` → field reverts, inline reason) |
| SSE | `task.changed` for this id → refetch; if the user is editing a field, show "Updated by `<actor>`" banner instead of overwriting the input. `pull_request.merged` for a linked PR (R2) → refetch Git panel |

### S-10 Documents · T-074, T-035 · wireframes: [list + viewer](wireframes/10-documents.html) · [editor](wireframes/10-document-editor.html) · [versions + diff](wireframes/10-document-versions.html)

| | |
|---|---|
| Roles | all project roles read (per `visibility`; `private` = creator only); M, D, Ds, Q create and edit native documents; restore: M and the document's creator (OQ-007 extension, assumed) |
| Purpose | browse by category, read, edit native Markdown, compare and restore versions (FR-11.2, FR-11.4, FR-11.5); keep generated content distinguishable (BR-013) |
| Data | list: title, category (`type`), origin, generator, visibility, repository + path, updated at, updated by, version. Viewer: rendered content, provenance header (origin, source path, branch, commit, URL), linked entities (tasks, decisions). Versions: version, time, actor, changed fields, source commit. Diff: two versions' title + content |
| Actions | filter by category (left rail), open, *New document* (title, category, visibility), edit native (`origin = platform`) documents only — synced, uploaded, generated and agent documents show *Edit at source* or are read-only with the reason; Write / Preview tabs (OQ-049); save with optional change note; compare any two versions (side-by-side / inline); restore a version of a native document (confirm; creates a new version); accept Agent document |
| Filters / sort / pagination | category, origin (source / platform / generated / agent), repository, search title; sort updated (default), title; 50 per page; versions 50 per page |
| SSE | `document.published` → refresh list row; in viewer, banner "New version available"; in editor, warn before overwrite (version check on save) |

### S-11 Activity timeline · T-075, T-036 · [wireframe](wireframes/11-activity.html)

| | |
|---|---|
| Roles | all project roles |
| Purpose | project events in time order (FR-1.8) |
| Data | per event: occurred at, event type, entity type + reference (title or external id, link if the entity exists on the platform), source type + name (badge), repository, actor (user / agent / system), short summary, sync result (`applied` / `skipped` / `conflict` / `failed`) for admins |
| Actions | filter; open entity; group by day; copy event id (admins, for diagnostics) |
| Filters / sort / pagination | repository, entity type, source type, date range (from / to); newest first only; 50 per page, "Load older" |
| SSE | any change type for the project → banner "n new events · Show" at the top (no auto-insert while the user reads older pages) |

### S-12 PM overview (progress) · T-077, T-018 · [wireframe](wireframes/12-pm-overview.html)

| | |
|---|---|
| Roles | all project roles read; M changes the rule (in S-06) |
| Purpose | progress with transparent rule (FR-6.7, AC-13), distribution, milestones, blocked tasks (FR-6.2 R1 part) |
| Data | progress: value, rule name, rule inputs (done, total, cancelled excluded, weights if priority-weighted), counted task list (on demand); tiles: % done, done of total, in progress, backlog split ready / blocked; distribution by status, by assignee, by repository; milestones (name, target date, status, done / total, late flag); blocked tasks (title, blocked by, since, assignee); trend (weekly done count from history, last 12 weeks); summary sentence |
| Actions | open "How this is counted" panel; click any segment → board filtered accordingly; open milestone in Gantt |
| Filters / sort / pagination | milestone filter for the whole page; blocked list ≤ 20 with "See all on board" |
| SSE | `task.changed`, `milestone.changed` → refetch progress (debounced 2 s) |

### S-13 Gantt · T-078, T-034 · [wireframe](wireframes/13-gantt.html)

| | |
|---|---|
| Roles | all project roles read; M, D, Ds, Q drag the bar of a platform-native task to move its `start_date` / `due_date` (T-078); synchronized bars are locked with the reason, their dates edited in task detail |
| Purpose | schedule: bars start → due, grouped by milestone, milestone markers, dependency links (FR-5.13, D-006) |
| Data | per task: title, status, assignee, milestone, `start_date`, `due_date`, derived start + how derived (OQ-035: `start_date`, first move to `in_progress`, or none), source badge; per milestone: name, target date, status; dependency edges (blocking → blocked) |
| Actions | zoom day / week / month (T-078); today; collapse milestone group; click bar → task sheet; drag a platform bar; "Unscheduled" lane below the chart |
| Filters / sort / pagination | the board's filters, same query string (T-078): search, repository, status (default hides `cancelled`), assignee, milestone, priority, type, label, blocked, Agent only; groups ordered by milestone `position`, tasks by start date; loads all tasks of the project in pages of 100 (cap 1000; beyond that the chart asks for a milestone filter) |
| SSE | `task.changed`, `milestone.changed` → refetch affected rows |

### S-14 Management view · T-088, T-018, T-087

Layout follows S-12: summary sentence, tiles, then panels. Organization navigation gains *Management* (the
reserved *Portfolio* slot) between *Projects* and *Settings*, for every member.

| | |
|---|---|
| Roles | O/A see every project of the organization; any other member sees the same view over the projects they are a member of (OQ-190); no new role. Archived projects are left out. Read only |
| Purpose | the organization's projects side by side: health, delayed milestones, resource allocation, pending client approvals, scope changes, reports (FR-6.6, AC-25) |
| Data | **summary sentence**: "n projects: a on track, b at risk, c off track; m milestones late; k client approvals waiting". **Tiles**: on track / at risk / off track counts, late milestones, client approvals pending, change requests waiting. **Projects table**, one row per project: name, status, project manager, target date, progress % with rule name (as S-05), health label (OQ-192) with the flag count per rule, late milestones (count), client approvals pending (count, oldest age in days), change requests waiting / decided in the last 30 days (OQ-193), latest daily and weekly report (title, date; OQ-179). **Health panel** (on demand, per project): every rule with its count, the thresholds and the date judged on (same words as S-12 *Delivery risks*), link to S-12. **Delayed milestones**: project, milestone, target date, unfinished task count, oldest target first. **Resource allocation** (D-011): open-task count (not `done` or `cancelled`) per assignee per project as a person × project table with a total per person; people with no open task are left out; nothing about capacity, estimates or load |
| Actions | project name → S-12; health label → health panel; late milestone → S-13 of its project; client approvals count → S-12 `#approvals`; change requests → S-12 *Requirement changes*; report → S-10 document; allocation cell → S-08 board filtered to that assignee |
| Filters / sort / pagination | health (all, on track, at risk, off track); "my projects"; sort health (off track first, default), name, target date; all projects the caller sees, no pagination (cap 200, then the table asks for a filter); delayed milestones ≤ 50; allocation all people with an open task |
| Empty / error | no project visible: "No projects you can see" with a link to S-05; a quiet organization says each panel checked and found nothing; a failed load: retry, as S-12 |
| SSE | — (organization-wide, like S-05: refreshes on focus and every 60 s while visible) |

### S-15 Reports across projects · T-094, T-087

Layout follows S-10's document list: a summary sentence, the filters, then a table. Organization navigation
gains *Reports* (the reserved slot) after *Management*, for every member.

| | |
|---|---|
| Roles | O/A see the reports of every project of the organization; any other member those of the projects they are a member of (OQ-194, as OQ-190); no new role. Archived projects are left out. Within a project only reports the caller may read as documents. Read only |
| Purpose | the structured reports of every project the caller may see, side by side (FR-12.5, AC-25); nothing is generated for the page (OQ-197) |
| Data | **summary sentence**: "n reports from p projects" (with the filters, "matching"). **Reports table**, one row per report (OQ-195): period (a date for the daily reports, "start – end" for the weekly summary), report type, project, title. The time zone the periods are in is named once under the table |
| Actions | title → S-10 document of its project; project → S-12 |
| Filters / sort / pagination | project (one, among the projects the caller sees), report type (one, FR-12.3 order; the API takes several of each), period from / to (a report whose period overlaps them); newest period first, then project, then type (OQ-196); 50 per page, "Load more" with the cursor; filters in the query string |
| Empty / error | no project visible: "No projects you can see" with a link to S-05; projects but no report yet: "No reports yet. Reports are made every day at 08:00 in the organization's time zone"; filters match nothing: "No reports match these filters" with a clear-filters action; a failed load: retry, as S-12 |
| SSE | — (organization-wide, like S-14: refreshes on focus) |

## 6. REST needs

What the screens above need from the API. Base conventions stay as in `docs/fsd/rest-api-contract.md`
(cursor lists, error shape). Owner = task that builds the endpoint.

### Cross-cutting (T-012)

- Every list: `?cursor=&limit=` (default 50, max 100), `{ items, next_cursor }`, plus `total` where a
  screen shows a count (board columns, members, project list).
- Filters as repeated query parameters (`?status=todo&status=blocked`); sort as `?sort=field` /
  `?sort=-field`.
- Every mutable resource returns `version`; `PATCH` takes `If-Match: <version>` and answers `409
  version_conflict` with the current record.
- Source-ownership refusal: `422 { error: "source_owned", message, issues: [{ field, owner, source_path }] }`.
- Permission refusal: `403 forbidden`; a resource the caller may not read: `404 not_found` (no leak).
- Read responses of tasks and documents carry `editable_fields: string[]` computed from source ownership
  **and** the caller's permission, so the UI never re-implements the rules.
- Embedded summaries instead of bare ids where a screen shows a name: `assignee { id, name, image }`,
  `repository { id, name }`, `milestone { id, name }`, `actor { type, id, name }`.

### Resources

| # | Resource / endpoint | Fields the UI needs | Filters / sort | List size | Screens | Owner |
|---|---|---|---|---|---|---|
| R-01 | `GET /api/auth/session` | user `{ id, name, email, image }`; memberships `[{ organization { id, name, slug }, role, status }]`; last used org / project | — | all | S-01, S-02 | T-030 |
| R-02 | invitations: `POST /api/organizations/:orgId/invitations`, `GET …/invitations`, `POST …/invitations/:id/resend`, `DELETE …/invitations/:id`; public `GET /api/invitations/:token`, `POST /api/invitations/:token/accept`, `…/decline` | id, email, role, state, invited_by `{ name }`, sent_at, expires_at; public read: organization name, inviter name, role, email | state | ≤ 100 | S-03, S-04 | T-119 (`invitations` table; the link is returned once, on create and resend) |
| R-03 | `GET/PATCH /api/organizations/:orgId` | id, name, slug, settings, created_at, version | — | — | S-04 | T-031 |
| R-04 | `GET/PATCH/DELETE /api/organizations/:orgId/members[/:id]` | id, user `{ id, name, email, image }`, role, status, joined_at, `is_last_owner` | q, role, status; sort name, role, joined_at | 50, `total` | S-04, pickers | T-031 |
| R-05 | `GET/POST /api/projects` | id, name, description, status, visibility, project_manager `{ id, name }`, start_date, target_date, my_role, repository_count, task_counts `{ open, blocked }`, progress `{ value, rule_name }`, last_activity_at | q, status, mine; sort -last_activity_at, name, target_date | 50, `total` | S-01, S-05 | T-032 (counts + progress need T-018) |
| R-06 | `GET/PATCH /api/projects/:projectId` | R-05 fields + settings `{ progress_rule { id, options } }`, version, `permissions: string[]` of the caller (drives which actions show) | — | — | S-06, all project screens | T-032 |
| R-07 | `GET/POST/PATCH/DELETE /api/projects/:projectId/members[/:id]` | id, user `{ id, name, email, image }`, role, permissions | q, role | ≤ 100 | S-06, assignee picker | T-032 |
| R-08 | `GET/POST/PATCH/DELETE /api/projects/:projectId/repositories[/:id]` | id, provider, external_id, name, url, default_branch, integration_status, last_synced_at, version | — | ≤ 100 | S-07, repository filters, source badges | T-033 |
| R-09 | `GET /api/repositories/:id/health`, `POST /api/repositories/:id/sync` | adapter_type, adapter_version, sync_mode, status, last_run `{ started_at, finished_at, applied, skipped, conflict, failed }`, errors `[{ at, event_id, reason }]`, dead_letter_count | errors cursor | errors 20 | S-07 | T-054 (R2) |
| R-10 | `GET /api/projects/:projectId/tasks` | id, title, type, status, original_status, priority, labels, assignee, milestone, start_date, due_date, source, source_type, repository, external_id, source_url, is_blocked, blocked_by_count, comment_count, created_via, accepted_at, editable_fields, updated_at, version | q (title, external_id), status[], assignee (`me`, `none`, id), repository / source, milestone, priority[], label[], type, blocked, created_via; sort -updated_at, due_date, priority, title, status | 50 (≤ 100); Kanban 50 per status (OQ-047) | S-08, S-12, S-13 | T-034 |
| R-11 | `GET /api/projects/:projectId/tasks/counts?group_by=status\|assignee\|repository\|milestone` (same filters as R-10) | `[{ key, label, count }]` | R-10 filters | all groups | S-08 column totals, S-12 distribution | T-034 |
| R-12 | `GET /api/tasks/:taskId` | R-10 fields + description, source_path, source_reference, source_version, source_updated_at, field_ownership `{ <field>: "source" \| "platform" }`, lock_reason per source-owned field, dependencies `{ blocking: [...], blocked_by: [...] }` (id, title, status, external_id), accepted_by `{ name }` | — | — | S-09 | T-034 |
| R-13 | `POST /api/projects/:projectId/tasks`, `PATCH /api/tasks/:taskId` (`If-Match`) | writable: title, description, status, priority, assignee_id, labels, milestone_id, start_date, due_date; errors `source_owned`, `version_conflict`, validation `issues` | — | — | S-08, S-09 | T-034 |
| R-14 | `GET /api/tasks/:taskId/history` | version, created_at, actor `{ type, id, name }`, changes `[{ field, before, after }]` | — | 50, newest first | S-09, S-12 trend (server side) | T-034 |
| R-15 | `GET/POST /api/tasks/:taskId/comments` | id, author `{ id, name, image }`, created_via, accepted_at, body (Markdown), created_at | — | 50, oldest first | S-09 | T-034 |
| R-16 | `POST/DELETE /api/tasks/:taskId/dependencies` | `{ blocking_task_id }`; errors: cycle, other project | — | — | S-09 | T-034 |
| R-17 | `POST /api/tasks/:taskId/accept`, `POST /api/comments/:id/accept`, `POST /api/documents/:id/accept` | sets accepted_by / accepted_at | — | — | S-08, S-09, S-10 | T-064 (OQ-050 schema change), T-034, T-035 |
| R-18 | `GET /api/tasks/:taskId/links` (PRs, commits) + `POST/DELETE` manual link | type, external_id, title / message, status, branch, author, url, link_method (`convention` / `manual`) | — | all | S-09 | T-043 (R2) |
| R-19 | `GET/POST/PATCH /api/projects/:projectId/milestones` | id, name, description, target_date, status, position, task_counts `{ done, total }`, is_late, version | status | all (≤ 100) | S-08 filter, S-12, S-13 | T-117 |
| R-20 | `GET /api/projects/:projectId/schedule` | tasks: id, title, status, assignee, milestone_id, start, due, start_derivation (`start_date` / `first_in_progress` / `none`), source badge fields; dependencies: `[{ blocking_task_id, blocked_task_id }]` | milestone, assignee, repository, status | pages of 100 | S-13 | T-117 (derivation rule in `packages/domain`, OQ-035) |
| R-21 | `GET /api/projects/:projectId/progress` | rule `{ id, name, options }`, value, inputs `{ done, total, cancelled_excluded, weights? }`, counted_task_ids (on `?explain=1`), tiles `{ done, in_progress, ready, blocked, waiting }`, milestones summary, blocked list (≤ 20), trend `[{ week, done }]` (12) | milestone | — | S-12, S-05 | T-117 (rule from T-018) |
| R-22 | `GET/POST /api/projects/:projectId/documents` | id, title, type (category), format, origin, generator, visibility, repository, source_path, source_url, updated_at, updated_by `{ name }`, version, created_via / accepted_at (agent), editable_fields | type[], origin[], repository, q; sort -updated_at, title | 50 | S-10 | T-035 |
| R-23 | `GET/PATCH /api/documents/:id` (`If-Match`) | R-22 fields + content, source_branch, source_commit, source_reference, links `[{ entity_type, entity_id, title }]` | — | — | S-10 | T-035 |
| R-24 | `GET /api/documents/:id/versions[/:version]`, `GET /api/documents/:id/diff?from=&to=`, `POST /api/documents/:id/versions/:version/restore` | version, created_at, actor, changed_fields, source_commit, note; diff: hunks (line mode) or both contents | — | 50 | S-10 | T-035 |
| R-25 | `GET /api/projects/:projectId/activity` | id, occurred_at, event_type, entity `{ type, id?, external_id, title? }`, source `{ type, name }`, repository, actor `{ type, id, name }`, summary, sync_result (admins) | repository, entity_type[], source_type[], from, to | 50, newest first | S-11 | T-036 |
| R-26 | `GET /api/events/stream?project_id=` (SSE) | as in the contract; the UI also needs `version` in `data` to skip echoes of its own writes | — | — | all project screens | T-038 |
| R-27 | `GET /api/organizations/:orgId/management` | `today`, `time_zone`; `projects [{ id, name, status, project_manager { id, name }, target_date, progress { value, rule_name }, health (`on_track` · `at_risk` · `off_track`), risk_counts { task_overdue, task_blocked, milestone_overdue, approval_pending }, thresholds, late_milestones, client_approvals { pending, oldest_requested_at }, change_requests { waiting, decided_recently }, reports { daily, weekly } (`{ id, title, date }` or null) }]`; `late_milestones [{ project { id, name }, id, name, target_date, open_tasks }]`; `allocation [{ assignee { id, name }, counts [{ project_id, open }], total }]` | `health`, `mine`; sort `health`, `name`, `target_date` | ≤ 200 projects | S-14 | T-088 (OQ-190 – OQ-193, D-011) |
| R-28 | `GET /api/organizations/:orgId/reports` | `items [{ id, title, report_type, period_start, period_end, time_zone, project { id, name }, updated_at }]`, `next_cursor`, `total`; `projects [{ id, name }]` the caller sees (for the filter), `truncated` | `project[]`, `type[]`, `from`, `to`; newest period first | 50 (≤ 100), over ≤ 200 projects | S-15 | T-094 (OQ-194 – OQ-197) |

Not in the current route list and added by this table: R-02 invitation routes (detail), R-11, R-14,
R-16, R-17, R-18, R-19, R-20, R-21 and the diff endpoint in R-24.

## 7. Open points from the design

- OQ-047 board pagination, OQ-048 Git panel before integration, OQ-049 Markdown editor, OQ-050 Agent
  marker for tasks and comments: added 2026-12-17, state `assumed`.
- R-19, R-20, R-21: built by T-117 (added at T-069 close); T-077 and T-078 depend on it.
- SSE has no integration-status change type (S-07); T-054 decides between polling and a new type.
- Restore permission (S-10) extends the OQ-007 matrix; to be confirmed with OQ-007.
- S-14 (T-088, 2027-01-01): no wireframe; layout follows S-12. Unassigned open tasks are not in the allocation table
  (D-011 counts per assignee only); adding an *Unassigned* row would need a D-011 change.
