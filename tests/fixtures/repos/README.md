# Fixture repositories

Two repositories in the shapes of source §4.1 Repository A and Repository B, connected to one project in the
tests that use them (T-046, T-047, T-102). They hold equivalent information in different structures and with
different task conventions.

|                    | `repo-a/` (source §4.1 A)                                                           | `repo-b/` (source §4.1 B)                                                           |
| ------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Agent instructions | `CLAUDE.md`                                                                         | `AGENTS.md`                                                                         |
| Tasks              | `BACKLOG.md`: `## TASK-n Title` headings, `Status: <word>` line, body = description | `TASKS.md`: checklist `- [ ] WEB-n Title — <status words>`                          |
| Status words       | `pending`, `in_progress`, `completed`, `blocked` (mapped), `on hold` (unmapped)     | `Shipped`, `Doing`, `Waiting for review`, `Not started`, `Dropped` (none canonical) |
| Documentation      | `docs/architecture.md`, `docs/requirements.md`                                      | `documentation/system-design.md`, `documentation/specifications.md`                 |
| Configuration      | `.project-sync.yaml` (source §4.3 example)                                          | none: discovery by convention only                                                  |
| Code               | `src/`                                                                              | `app/`                                                                              |

What each proves:

- **AC-1** (two structures, one project): both connect to the same project; ids `TASK-n` and `WEB-n` never clash,
  and tasks are unique per integration anyway (OQ-043).
- **AC-2** (different task conventions): `repo-a` is parsed through its configured mapping; `repo-a`'s
  `TASK-5` (`on hold`) exercises the unmapped-status fallback to `todo` with a warning (OQ-102); `repo-b`'s
  `TASKS.md` is reported as a task source candidate until a mapping is configured (adapter-contract.md).
- **AC-3** (status mapping): `repo-a`'s mapping is the source §4.3 example.
- **AC-4** (documentation without restructuring): `repo-a` through configured paths, `repo-b` through
  conventions only (`AGENTS.md` → `agent_instructions`, `*system-design*.md` → `architecture`,
  `*specification*.md` → `specification`, FR-3.14).

`platform.project_id` and `platform.integration_id` in `repo-a/.project-sync.yaml` are placeholders; a test
replaces them with the ids it creates. Do not edit a fixture to make a test pass: add a new one.
