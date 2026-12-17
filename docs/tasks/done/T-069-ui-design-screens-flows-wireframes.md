# T-069 — UI design screens flows wireframes

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-17 · **Size:** M
**Satisfies:** tooling · **Depends on:** — · **Gated by:** —
**Files:** `docs/design/screens.md`, `docs/design/wireframes/`

## Goal

The R1 screens are designed before the REST API is filled in: a screen inventory with the data each screen needs, the main user flows, low-fidelity wireframes and the design tokens and shadcn/ui components the web app will use. The data needs feed T-012 and the API tasks, and the UI tasks build against the wireframes.

## Acceptance

- [x] `docs/design/screens.md` lists every R1 screen (shell and switcher, sign-in / invitation, organization admin, projects and repositories, task board and task detail, document viewer / editor, activity timeline, PM progress, Gantt) with, per screen: role(s), purpose, data shown, actions, filters / sorting / pagination, and which updates arrive over SSE
- [x] Main flows drawn: sign-in → project list → project → board → task detail; invitation acceptance; repository registration and sync status
- [x] Low-fidelity wireframes for each R1 screen in `docs/design/wireframes/` (HTML or images), including empty, loading and error states for the board and task detail
- [x] Design tokens (colour, type, spacing, radius) and the shadcn/ui component list recorded in `screens.md`
- [x] Per-screen data needs collected into a "REST needs" table that names the resources, fields, filters and list sizes T-012 and T-031–T-036 must provide
- [x] Provenance and authority are visible in the design: source-owned vs platform-owned fields, agent-generated and AI-derived content marked (BR-012, BR-013)
- [x] T-070–T-078 Notes link to the wireframes they build
- [x] Tests: none (design artifact; reviewed by the user)

## Notes

- 2026-12-15: added after the bootstrap plan had UI only in Phase 8; designing first so the screens shape the REST contract (`docs/fsd/rest-api-contract.md` is still a skeleton). Read spec §2 (roles), FR-6 and the FR items cited by T-070–T-078.
- Open questions that touch the design: OQ-007 (roles and permission matrix), OQ-006 (default progress rule for FR-6.7). Design around them; do not answer them here.
- R4/R5 views (designer, QA, client portal, management) are out of scope; note only where the shell must leave room for them.
- 2026-12-17: inventory, flows, markers, tokens and REST needs in `docs/design/screens.md`; 18 HTML wireframes
  in `docs/design/wireframes/` (open `index.html`). Added OQ-047 (board pagination), OQ-048 (Git panel before
  integration), OQ-049 (Markdown editor), OQ-050 (Agent marker on tasks and comments), all `assumed`. REST needs
  R-19 (milestones), R-20 (schedule) and R-21 (progress) have no owner task yet.
- 2026-12-17: closed. Design accepted by the user. Follow-ups: T-117 (milestones, schedule and progress API:
  R-19–R-21), which T-077 and T-078 now depend on; OQ-050 storage for agent-generated tasks and comments
  noted on T-064. Open for later tasks: SSE type for integration status (T-054), restore permission (OQ-007).
