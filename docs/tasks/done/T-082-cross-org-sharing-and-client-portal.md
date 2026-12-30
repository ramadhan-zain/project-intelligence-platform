# T-082 — Cross org sharing and client portal

**Phase:** 4 — Services / API · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, AC-23, AC-27, AC-28 · **Depends on:** T-026, T-017, T-070 · **Gated by:** —
**Files:** `apps/api/src/routes/shares.ts`, `apps/web/src/app/(portal)/`

## Goal

Managers share a project with another organization with explicit permissions and can revoke it; client members use a portal that shows only shared information.

## Acceptance

- [x] Share requires an explicit grant by a project manager / owner; audited
- [x] Client sees overview, milestones, deliverables, approvals, CRs, release notes, shared docs — nothing internal
- [x] Revocation takes effect on the next REST, MCP and SSE request
- [x] Tests: `tests/integration/security/sharing.test.ts`, `tests/e2e/client-portal.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-039: share create / change / revoke go through `recordAudit`; add the actions to `AUDIT_ACTIONS` (OQ-080).
- 2026-12-18: T-032 resolves `/api/projects/:projectId` to its organization through
  `app.find_project_organization` (migration `0009_project_version`), which answers only for active members of
  the owning organization (OQ-070). Extend it, or add a share-aware lookup, for members of a sharing organization.
- 2026-12-30: done. Shares are granted by organization slug with `project.manage` and audited
  (`project_share.created` / `.changed` / `.revoked`, OQ-166); the portal shows what OQ-167 lists. Rather than
  widening `app.find_project_organization`, portal reads run in the caller's own tenant through a share-scoped RLS
  branch: `withShare` sets `app.share_project_id` and `share_read` policies admit only that project's rows the
  share's flags allow (migration 0030, OQ-168). Channels and revocation: OQ-169 (REST portal routes; SSE filtered
  to task, shared document and milestone notices and closed when the share goes; MCP serves no shares). Deviation
  from **Files:** the portal pages are under `apps/web/src/app/[orgSlug]/(portal)/shared/[projectId]/` (the
  caller's own organization in the path, like every other screen); management at Settings → Sharing. REST
  contract 1.26.
