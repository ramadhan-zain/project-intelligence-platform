# T-069 — UI design screens flows wireframes

**Phase:** 8 — UI · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** tooling · **Depends on:** — · **Gated by:** —
**Files:** `docs/design/screens.md`, `docs/design/wireframes/`

## Goal

The R1 screens are designed before the REST API is filled in: a screen inventory with the data each screen needs, the main user flows, low-fidelity wireframes and the design tokens and shadcn/ui components the web app will use. The data needs feed T-012 and the API tasks, and the UI tasks build against the wireframes.

## Acceptance

- [ ] `docs/design/screens.md` lists every R1 screen (shell and switcher, sign-in / invitation, organization admin, projects and repositories, task board and task detail, document viewer / editor, activity timeline, PM progress, Gantt) with, per screen: role(s), purpose, data shown, actions, filters / sorting / pagination, and which updates arrive over SSE
- [ ] Main flows drawn: sign-in → project list → project → board → task detail; invitation acceptance; repository registration and sync status
- [ ] Low-fidelity wireframes for each R1 screen in `docs/design/wireframes/` (HTML or images), including empty, loading and error states for the board and task detail
- [ ] Design tokens (colour, type, spacing, radius) and the shadcn/ui component list recorded in `screens.md`
- [ ] Per-screen data needs collected into a "REST needs" table that names the resources, fields, filters and list sizes T-012 and T-031–T-036 must provide
- [ ] Provenance and authority are visible in the design: source-owned vs platform-owned fields, agent-generated and AI-derived content marked (BR-012, BR-013)
- [ ] T-070–T-078 Notes link to the wireframes they build
- [ ] Tests: none (design artifact; reviewed by the user)

## Notes

- 2026-12-15: added after the bootstrap plan had UI only in Phase 8; designing first so the screens shape the REST contract (`docs/fsd/rest-api-contract.md` is still a skeleton). Read spec §2 (roles), FR-6 and the FR items cited by T-070–T-078.
- Open questions that touch the design: OQ-007 (roles and permission matrix), OQ-006 (default progress rule for FR-6.7). Design around them; do not answer them here.
- R4/R5 views (designer, QA, client portal, management) are out of scope; note only where the shell must leave room for them.
