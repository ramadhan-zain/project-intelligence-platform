# T-026 — Schema requirements qa approvals shares

**Phase:** 3 — Persistence · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-2.3, FR-2.8, FR-2.9, FR-2.11 · **Depends on:** T-021 · **Gated by:** —
**Files:** `packages/db/src/schema/collaboration.ts`

## Goal

Requirements with versions, change requests, approvals, QA results, design references and project shares exist in the schema, so release 4 builds on a complete canonical model.

## Acceptance

- [x] Requirement versions immutable once approved
- [x] Approval references `(entity_type, entity_id)`; QA result references task and/or requirement
- [x] `project_shares` carries the FR-10.4 permission flags and `revoked_at`
- [x] Tests: `tests/integration/db/collaboration.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-19: done. Migration `0011_collaboration`, schema `packages/db/src/schema/collaboration.ts`:
  `requirements` (code unique per project) + `requirement_versions`, `change_requests` (`CR-<n>`, impact list,
  OQ-011), `design_references` (http(s) URL, requirement and/or task, OQ-012), `approvals` (`entity_type` from
  `APPROVAL_TARGETS`, optional `entity_version` for a requirement, `approval_type` internal | client, decision
  needs approver and time, OQ-037), `qa_results` (task and/or requirement; `result` exactly when completed),
  `project_shares` (FR-10.4 flags as `text[]`, `revoked_at` / `revoked_by`, one live share per organization).
  An approved requirement version is frozen by a trigger (not a REVOKE: approving is itself an UPDATE); it binds
  the owner role too. RLS: tenant policy everywhere; the shared-with organization may also SELECT its shares
  (reading the shared project itself is T-082). Value lists chosen here (requirement, CR, approval and QA
  statuses) are schema defaults for T-080 / T-081 / T-084 to refine. Services and audit actions come with those
  tasks; the polymorphic approval target is checked by the service, as for document links.
