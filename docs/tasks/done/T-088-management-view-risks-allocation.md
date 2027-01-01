# T-088 — Management view risks allocation

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2027-01-01 — D-011 · **Size:** L
**Satisfies:** FR-6.6, FR-6.2 · **Depends on:** T-077, T-018 · **Gated by:** — (OQ-015 decided — D-011)
**Files:** `apps/web/src/app/[orgSlug]/management/`, `apps/web/src/app/[orgSlug]/p/[projectId]/overview/`

## Goal

Management sees organization-wide project health, delayed milestones, resource allocation, pending client approvals and scope changes; the PM view gains approvals, requirement changes and delivery risks.

## Acceptance

- [x] Risk flags explained (which rule fired, on which items)
- [x] Resource allocation shows what OQ-015 decides, nothing more: open-task count per assignee per project (D-011)
- [x] Tests: `tests/e2e/management.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2027-01-01: OQ-015 decided (D-011): open-task count per assignee per project, no capacity model; status → ready.
- 2027-01-01: started. The `(org)` route group named at bootstrap does not exist; organization pages live under
  `[orgSlug]/`. OQ-190 – OQ-193 recorded (PO accepted the proposals): who sees the view, where risk thresholds live,
  what project health is, what scope changes and project reporting show. No screen design yet (screens.md lists the
  management view as not designed); S-14 to be written from the S-12 layout before the screen.
- 2027-01-01: risk flags wired (they were domain-only, T-018's follow-up never reached the API):
  `listRiskInputs` in `packages/db/src/planning.ts` (blocked time = first version of the latest blocked stretch in
  `task_versions`), `GET /api/projects/:projectId/risks` (contract `getRisksRoute`, REST contract 1.34),
  `apps/api/src/services/risks.ts` (organization calendar date, thresholds from `settings.risk_thresholds`, a refused
  value = defaults). Tests: `tests/integration/api/risks.test.ts`, route listed in `security/isolation.test.ts`.
  Left: risks, approvals and requirement changes on S-12; the management route and screen; e2e.
- 2027-01-01: S-12 gains three panels (`apps/web/src/components/projects/delivery-panels.tsx`): *Delivery risks*
  (each flag: kind, item linked, "Rule: …" and the inputs it read; "How risks are found" lists every rule with its
  count, the thresholds and the date judged on), *Outstanding approvals* (pending, internal and client, oldest first,
  ≤ 20 with the total) and *Requirement changes* (change requests submitted, and decided in the last 30 days, as
  OQ-193 defines scope changes). They cover the whole project, not the milestone filter; the R1 placeholder is gone.
  e2e: second test in `tests/e2e/pm-view.spec.ts` (overdue flag, rules, thresholds, a pending approval). Full e2e
  20 / 20 against the dev stack rebuilt. Left: S-14 spec, the management route and screen, `management.spec.ts`.
- 2027-01-01: S-14 written in `docs/design/screens.md` (route `/:orgSlug/management`, REST need R-27 `GET /api/organizations/:orgId/management`); no wireframe, layout from S-12.
- 2027-01-01: R-27 and S-14 built. `GET /api/organizations/:orgId/management` (contract `management.ts`, REST
  contract 1.35; `apps/api/src/routes/management.ts`; reads in `packages/db/src/management.ts`:
  `managementProjectCounts`, `openTasksByAssignee`); health from `projectHealth` in `packages/domain/src/risks.ts`
  (OQ-192). Projects come from `listProjects` with `mine` for anyone but owners and admins (OQ-190); risk inputs
  are read per project (≤ 200 projects, one transaction). Screen `[orgSlug]/management`
  (`apps/web/src/components/management/management-view.tsx`), *Management* in the organization navigation for
  every member; filters and sort in the query string; refresh on focus and every 60 s. Tests: unit
  `tests/unit/domain/risks.test.ts` (health), integration `tests/integration/api/management.test.ts` (4) and the
  route in `security/isolation.test.ts`, e2e `tests/e2e/management.spec.ts`. `shell.spec.ts` now matches "Live"
  exactly: "Delivery risks" on S-12 contains it. Checks: lint clean, typecheck clean, unit 722, integration 778,
  e2e 21 against the dev stack rebuilt.
- 2027-01-01: closed. Built: `GET /api/projects/:projectId/risks` (REST 1.34) and delivery risks, outstanding
  approvals and requirement changes on the PM overview (S-12); `GET /api/organizations/:orgId/management` (R-27,
  REST 1.35) and the S-14 management view at `/:orgSlug/management`. Choices: D-011 (allocation = open-task counts),
  OQ-190 – OQ-193 (visibility, thresholds storage, health labels, scope changes and reporting), all assumed.
  Follow-ups: T-129 (edit risk thresholds in project settings). Not done: risk inputs are read per project (≤ 200)
  in one transaction; batch if organizations grow. `REST_API_CONTRACT_VERSION` in `packages/contracts` still reads
  1.31.0 while the doc is at 1.35 (drift from before T-088). Close checks: lint clean, typecheck clean, unit 722 + web
  4, integration 778, e2e 21 on a rebuilt dev stack, trace 189/189.
