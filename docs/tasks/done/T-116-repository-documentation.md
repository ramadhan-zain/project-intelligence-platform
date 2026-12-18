# T-116 — Repository documentation

**Phase:** 10 — Deployment · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** NFR-16 · **Depends on:** — · **Gated by:** —
**Files:** `docs/README.md`, `README.md`, `AGENTS.md`

## Goal

The repository documentation set required by source §17.3 exists in the bootstrap layout (OQ-033), with a mapping table in `docs/README.md`, and agents are told to read the relevant document before implementing.

## Acceptance

- [x] Every §17.3 file mapped to its home; `docs/integrations/` holds GitHub, MCP and Claude Code guides once those tasks land
- [x] `CLAUDE.md` / `AGENTS.md` point to the docs index
- [x] Tests: none (docs task)

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. The mapping table existed from bootstrap; added `README.md`, the missing
  `design/screens.md` index row, the contract-vs-guide split for `docs/integrations/`, and a paragraph saying
  agents read what a task cites before implementing. `docs/integrations/` does not exist yet: the guides are
  part of T-040 (GitHub), T-063 (MCP) and T-049 (Claude Code), each now carrying a note, so the first box is
  met by mapping plus those notes rather than by files. `CLAUDE.md` and `AGENTS.md` link `docs/README.md`.
