# T-097 — External documentation adapters

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-11.7, FR-11.1 · **Depends on:** T-051 · **Gated by:** —
**Files:** `apps/worker/src/adapters/notion/`

## Goal

External documentation services (Notion first) are documentation sources through adapters, stored as canonical documents with source references.

## Acceptance

- [x] Notion page imported with category and source URL
- [x] Updates create new versions
- [x] Tests: `tests/integration/adapters/notion.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: done (OQ-151 refined by OQ-175). Table `documentation_sources` (migration 0033), token encrypted on the
  row and rotated with the integration secrets; `packages/db/src/documentation-sources.ts`. Adapter
  `apps/worker/src/adapters/notion/` (page → Markdown document, category, `client.ts` over fetch); job
  `apps/worker/src/jobs/documentation.ts` every 15 minutes. API `apps/api/src/routes/documentation-sources.ts`
  (REST contract 1.28); audit actions `documentation_source.created` / `.removed`. User guide
  `docs/integrations/notion.md`. No web screen for sources yet (OQ-175).
- 2026-12-30: follow-up T-125 (sources screen).
