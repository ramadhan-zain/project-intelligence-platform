# T-107 — Architecture constraint checks

**Phase:** 9 — Testing · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** NFR-11, BR-001 · **Depends on:** — · **Gated by:** —
**Files:** `.dependency-cruiser.cjs`

## Goal

Automated dependency rules keep provider code behind adapters, keep the core free of repository-structure assumptions, and keep `apps/web` from importing `packages/db`.

## Acceptance

- [x] Rules: `apps/*` may not import provider SDKs outside `providers/` / `adapters/`; `apps/web` may not import `packages/db`
- [x] Rule violations fail `make lint`
- [x] Tests: `make lint` in CI

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. New rule `providers-behind-adapters`: outside a `providers/` or `adapters/` folder, nothing
  in `apps/` or `packages/` imports a Git-host, task, documentation or LLM provider SDK (`@octokit`,
  `@gitbeaker`, `@linear/sdk`, Jira, `@atlassian`, `@notionhq`, `@anthropic-ai/sdk`, `openai`, Google, Mistral,
  Cohere, Ollama). The path also matches the bare module name, because an import of a package that is not
  installed (or not a dependency) does not resolve. That also showed `web-no-db` never fired for
  `import … from "@pip/db"` in `apps/web` (no such dependency, so no resolution); fixed the same way. Verified
  with probe files: a violation makes `make lint` exit 2; the same import under `adapters/` passes. CI runs
  `pnpm lint`. Follow-up: add a provider to the list when an adapter task brings a new SDK (T-040, T-090,
  T-095 – T-097).
