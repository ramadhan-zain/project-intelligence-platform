# T-083 — Designer interface

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2026-12-29 · **Size:** L
**Satisfies:** FR-6.3, AC-21 · **Depends on:** T-080, T-026 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/p/[projectId]/design/`, `apps/api/src/routes/design-references.ts`

## Goal

Designers publish design references, review and approve them, see design requirements, implementation progress and outstanding design dependencies (OQ-012).

## Acceptance

- [x] Publish → review → approve flow works; approvals audited
- [x] Design reference linked to requirement / task shows implementation progress
- [x] Tests: `tests/e2e/designer.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-29: `Files:` named `(project)/design/`, which does not exist; the project screens live under
  `[orgSlug]/p/[projectId]/`. New OQ-156 – OQ-161 (who publishes, the review lifecycle, design feedback, design
  requirements and progress, outstanding dependencies, no SSE type).
- 2026-12-29: migration `0028_design_reference_feedback` (`design_reference_comments`, `design_references.version`
  for `If-Match`, `app.find_design_reference_scope`); `packages/db/src/design-references.ts`; contract
  `packages/contracts/src/api/design-references.ts` (REST 1.24, error `not_in_review`); routes
  `apps/api/src/routes/design-references.ts`; action `design_reference.write` (owners, admins, managers,
  designers); audit actions `design_reference.approved` / `.rejected`. Web: *Design* in the project nav
  (outstanding dependencies, design requirements, references with review state, progress and feedback count),
  the reference screen (open design, edit, ask for review, approve / request changes, review history, feedback),
  and *Design references* on the requirement. Tests: `tests/integration/api/design-references.test.ts` (8),
  `audit.test.ts` (both actions), `isolation.test.ts` (8 routes), the permission matrix row;
  `tests/e2e/designer.spec.ts` (designer publishes for REQ-1 and asks for review, a started task shows as an
  outstanding dependency, the owner finds it on the requirement with its author, comments and approves, the
  viewer reads only).
- 2026-12-29: closed. Checks: lint clean; unit 689 + web 4 passed; integration 677 passed (53 files); e2e 13
  passed against the rebuilt dev stack (migration 0028 applied); trace 189 / 189. OQ-156 – OQ-161 stay `assumed`
  (no D-nnn). Follow-ups: design references reach clients through a share with T-082 (reading follows
  `requirement.read`, not shared yet); *Design requirements* is built from the loaded page of references (first
  50), a server-side grouping if projects outgrow it; no SSE type for design changes (OQ-161).
