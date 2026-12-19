# T-115 — Release pipeline

**Phase:** 10 — Deployment · **Release:** R1 · **Status:** active 2026-12-19 · **Size:** S
**Satisfies:** infra · **Depends on:** T-110, T-002 · **Gated by:** —
**Files:** `.github/workflows/release.yml`, `tools/bump-version.mjs`

## Goal

Tagging `vX.Y.Z` builds and pushes all images tagged `vX.Y.Z` and `latest`; a bump script updates `version` in every manifest listed in `CLAUDE.md`.

## Acceptance

- [x] `node tools/bump-version.mjs 0.2.0` updates every manifest
- [ ] Tag push produces images with both tags
- [ ] Tests: release workflow run

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-19: `tools/bump-version.mjs X.Y.Z` sets `version` in the nine manifests (only that line changes);
  `--check [X.Y.Z]` fails when they disagree or differ from the tag. Guard `tests/unit/guards/bump-version.test.ts`
  bumps a temporary copy of every workspace manifest (a new workspace package missing from the list fails it).
  `release.yml` now checks the tag against the manifests before building. **Left open:** the two boxes need a
  real tag push (owner's step): push `vX.Y.Z` after a bump PR, check GHCR shows `pip-*:vX.Y.Z` and `:latest`,
  then close.
