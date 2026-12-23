# T-049 — Claude code hooks cli

**Phase:** 5 — Integrations · **Release:** R3 · **Status:** done 2026-12-23 · **Size:** M
**Satisfies:** FR-8.6, FR-3.2, FR-3.6 · **Depends on:** T-037 · **Gated by:** —
**Files:** `packages/cli/`, `docs/integrations/claude-code.md`, `tools/bump-version.mjs`

## Goal

A `pip-sync` CLI posts envelopes (progress, task updates, implementation summaries) with an integration token, and a documented Claude Code hooks snippet calls it from any repository.

## Acceptance

- [x] `pip-sync publish-progress --task TASK-1 --summary …` posts a valid envelope; retries on 503
- [x] Example `.claude/settings.json` hook snippet documented and tested against the dev stack
- [x] CLI never sends repository content beyond what the command names
- [x] Tests: `tests/unit/cli/pip-sync.test.ts`, `tests/integration/cli/publish.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-116: also write the user guide `docs/integrations/claude-code.md` (installing and configuring the Claude Code hooks CLI) and link it from `docs/README.md` (NFR-16, OQ-033).
- 2026-12-22: from T-057: send `source.name: "pip-sync"` and `source.adapter_version` (the release version) on every
  envelope; intake refuses versions outside `ADAPTER_COMPATIBILITY["pip-sync"]` (adapter-contract.md §Compatibility).
- 2026-12-23: done (OQ-022 as assumed). `packages/cli` (`@pip/cli`, bin `pip-sync`): `publish-progress`,
  `update-task`, `publish-summary`, `hook`; target from `PIP_URL`, `PIP_TOKEN`, `PIP_ORGANIZATION_ID`,
  `PIP_PROJECT_ID`, `PIP_REPOSITORY_ID`, `PIP_TASK`. Each envelope is checked with `parseEventIntakeBody` before it
  is sent; 503 and network failures retried 4 times (0.5–4 s), other refusals not. `hook` reads only
  `hook_event_name` and `tool_name` from stdin and sends them as agent progress (`claude-code`). Usage errors exit 64,
  never 2 (Claude Code treats a hook's exit 2 as blocking). The version comes from the package manifest; the new
  manifest is in `tools/bump-version.mjs`, `docs/RELEASE.md` and `CLAUDE.md`. Checked against the dev stack through
  the proxy: hook and `publish-progress` events accepted, stored and marked `skipped` (`unsupported_event_type`)
  until T-065 processes them. Not published to a registry: installed from a checkout (`npm install -g ./packages/cli`).
