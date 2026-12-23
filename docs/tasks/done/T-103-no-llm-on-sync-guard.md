# T-103 — No llm on sync guard

**Phase:** 9 — Testing · **Release:** R2 · **Status:** done 2026-12-23 · **Size:** S
**Satisfies:** NFR-3, AC-18 · **Depends on:** T-051 · **Gated by:** —
**Files:** `tests/unit/guards/no-llm.test.ts`, `tests/integration/worker/no-llm-sync.test.ts`, `.dependency-cruiser.cjs`

## Goal

A guard proves ordinary Git and task sync never calls an LLM: dependency rules forbid sync modules from importing the LLM package, and an integration run with outbound network blocked passes.

## Acceptance

- [x] Dependency rule fails CI on a forbidden import
- [x] Full sync of fixtures passes with LLM env vars unset
- [x] Tests: `tests/unit/guards/no-llm.test.ts`; runtime half `tests/integration/worker/no-llm-sync.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: the sync path is `apps/worker/src/processors/` plus `@pip/domain` and `@pip/db`; none imports an LLM client today.
- 2026-12-23: done. Rule `no-llm-on-sync` in `.dependency-cruiser.cjs`: the sync path (`apps/worker/src/{processors,sync,adapters}`,
  `packages/{domain,db}/src`) may not import an LLM SDK (Anthropic, OpenAI, Google, Mistral, Cohere, Ollama, AI SDK,
  LangChain), matched by bare name so it holds before a package is installed, nor a first-party `llm/` module.
  Adapters may hold provider SDKs (T-107) but not LLM ones. The unit guard plants forbidden imports in a scratch tree
  and checks the exit code and each offender, an allowed `providers/llm/` outside the sync path, and the real sources.
  The integration test runs an initial sync and a full resync of both fixture repositories with LLM variables unset
  and every non-loopback socket and `fetch` refused. T-090 must put its provider outside the sync path.
