# Database schema

Generated from migrations by `make db-schema`; regenerate whenever a migration lands. Do not edit by hand.

Migrations: `0000_tenant_context.sql`, `0001_tenancy.sql`, `0002_tasks.sql`, `0003_events.sql`, `0004_documents.sql`, `0005_credentials.sql`, `0006_auth.sql`, `0007_invitations.sql`, `0008_organization_version.sql`, `0009_project_version.sql`, `0010_task_scope.sql`, `0011_collaboration.sql`, `0012_document_deletion.sql`, `0013_planning.sql`, `0014_git.sql`, `0015_event_processing.sql`, `0016_decision_blob_sha.sql`, `0017_sync_runs.sql`, `0018_retention.sql`, `0019_repository_removal.sql`, `0020_github_webhooks.sql`, `0021_incremental_sync.sql`, `0022_sync_recovery.sql`, `0023_release_commits.sql`, `0024_agent_marks.sql`, `0025_context_cache.sql`, `0026_implementation_summaries.sql`, `0027_requirement_task_links.sql`, `0028_design_reference_feedback.sql`, `0029_qa_result_bugs.sql`, `0030_client_portal.sql`, `0031_notifications.sql`, `0032_gitlab_provider.sql`, `0033_documentation_sources.sql`, `0034_change_requests.sql`, `0035_task_trackers.sql`, `0036_task_tracker_webhooks.sql`. Tenant context functions (`app.current_org_id()`,
`app.current_user_id()`) come from `0000_tenant_context.sql`.

## accounts

RLS: **off**

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| user_id | uuid | no |  | → users.id |
| account_id | text | no |  |  |
| provider_id | text | no |  |  |
| access_token | text | yes |  |  |
| refresh_token | text | yes |  |  |
| id_token | text | yes |  |  |
| access_token_expires_at | timestamp with time zone | yes |  |  |
| refresh_token_expires_at | timestamp with time zone | yes |  |  |
| scope | text | yes |  |  |
| password | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `accounts_provider_account_key` (provider_id, account_id)
- index `accounts_user_idx` (user_id)

## api_tokens

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| user_id | uuid | no |  |  |
| name | text | no |  |  |
| token_hash | text | no |  |  |
| hint | text | no |  |  |
| scopes | text[] | no |  |  |
| expires_at | timestamp with time zone | yes |  |  |
| revoked_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `api_tokens_token_hash_unique` (token_hash)
- foreign key `api_tokens_member_fk` (organization_id, user_id) → organization_members (organization_id, user_id)
- check `api_tokens_token_hash_check`: `token_hash ~ '^[0-9a-f]{64}$'`
- check `api_tokens_name_check`: `char_length(name) between 1 and 100`
- check `api_tokens_scopes_check`: `cardinality(scopes) >= 1 and scopes <@ array['read', 'write']::text[]`
- index `api_tokens_organization_user_idx` (organization_id, user_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## approvals

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| entity_type | text | no |  |  |
| entity_id | uuid | no |  |  |
| entity_version | integer | yes |  |  |
| approval_type | text | no | `'internal'` |  |
| status | text | no | `'pending'` |  |
| requested_by | uuid | yes | `app.current_user_id()` | → users.id |
| approver_id | uuid | yes |  | → users.id |
| decided_at | timestamp with time zone | yes |  |  |
| comment | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `approvals_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `approvals_entity_type_check`: `entity_type in ('requirement', 'change_request', 'deliverable', 'design_reference')`
- check `approvals_approval_type_check`: `approval_type in ('internal', 'client')`
- check `approvals_status_check`: `status in ('pending', 'approved', 'rejected', 'withdrawn')`
- check `approvals_decision_check`: `(status in ('approved', 'rejected')) = (decided_at is not null and approver_id is not null)`
- check `approvals_entity_version_check`: `entity_version is null or (entity_type = 'requirement' and entity_version >= 1)`
- index `approvals_entity_idx` (entity_type, entity_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, null) and approval_type = 'client'`
- `share_insert` (insert): check `app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id() and approval_type = 'internal' and entity_type = 'change_request' and status = 'pending' and requested_by = app.current_user_id() and approver_id is null`
- `share_update` (update): using `app.share_writes(project_id, 'approval') and approval_type = 'client' and status = 'pending'`; check `app.share_writes(project_id, 'approval') and approval_type = 'client' and status in ('approved', 'rejected') and approver_id = app.current_user_id()`

## audit_log

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  | → organizations.id |
| project_id | uuid | yes |  |  |
| actor_type | text | no |  |  |
| actor_id | uuid | yes | `app.current_user_id()` |  |
| action | text | no |  |  |
| target_type | text | no |  |  |
| target_id | text | no |  |  |
| before | jsonb | yes |  |  |
| after | jsonb | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `audit_log_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `audit_log_actor_type_check`: `actor_type in ('user', 'agent', 'system')`
- check `audit_log_actor_check`: `actor_type = 'system' or actor_id is not null`
- index `audit_log_organization_idx` (organization_id, created_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_insert` (insert): check `organization_id = app.share_organization_id() and project_id = app.current_share_project_id() and actor_type = 'user' and actor_id = app.current_user_id()`

## auth_rate_limits

RLS: **off**

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| key | text | no |  | PK |
| count | integer | no |  |  |
| window_started_at | timestamp with time zone | no |  |  |

Constraints:

- check `auth_rate_limits_count_check`: `count >= 1`

## branches

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| name | text | no |  |  |
| head_sha | text | yes |  |  |
| merged_into_default | boolean | no | `false` |  |
| merged_at | timestamp with time zone | yes |  |  |
| deleted_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `branches_id_project_organization_key` (id, project_id, organization_id)
- unique `branches_repository_name_key` (repository_id, name)
- foreign key `branches_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `branches_name_check`: `name <> ''`
- check `branches_head_sha_check`: `head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`
- check `branches_merged_at_check`: `merged_at is null or merged_into_default`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## change_requests

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| code | text | no |  |  |
| requirement_id | uuid | yes |  |  |
| title | text | no |  |  |
| description | text | no | `''` |  |
| reason | text | no | `''` |  |
| impact | jsonb | no | `'[]'::jsonb` |  |
| proposed | jsonb | yes |  |  |
| base_version | integer | yes |  |  |
| status | text | no | `'draft'` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_via | text | no | `'user'` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `change_requests_id_project_organization_key` (id, project_id, organization_id)
- unique `change_requests_project_code_key` (project_id, code)
- foreign key `change_requests_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `change_requests_requirement_fk` (requirement_id, project_id, organization_id) → requirements (id, project_id, organization_id)
- check `change_requests_code_check`: `code ~ '^CR-[1-9][0-9]*$'`
- check `change_requests_status_check`: `status in ('draft', 'submitted', 'approved', 'rejected', 'implemented', 'withdrawn')`
- check `change_requests_impact_check`: `jsonb_typeof(impact) = 'array'`
- check `change_requests_proposed_check`: `proposed is null or jsonb_typeof(proposed) = 'object'`
- check `change_requests_base_version_check`: `base_version is null or base_version >= 1`
- check `change_requests_created_via_check`: `created_via in ('user', 'agent', 'share')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, null) and status <> 'draft'`
- `share_insert` (insert): check `app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id() and status = 'submitted' and created_by = app.current_user_id() and created_via = 'share'`

## commits

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| sha | text | no |  |  |
| message | text | no |  |  |
| author_name | text | no |  |  |
| author_email | text | yes |  |  |
| author_login | text | yes |  |  |
| committed_at | timestamp with time zone | no |  |  |
| branch | text | yes |  |  |
| changed_files | text[] | no | `'{}'::text[]` |  |
| url | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `commits_id_project_organization_key` (id, project_id, organization_id)
- unique `commits_repository_sha_key` (repository_id, sha)
- foreign key `commits_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `commits_sha_check`: `sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`
- index `commits_project_committed_at_idx` (project_id, committed_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## context_cache

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| organization_id | uuid | no |  | → organizations.id |
| project_id | uuid | no |  |  |
| operation | text | no |  |  |
| input_hash | text | no |  |  |
| standing_hash | text | no |  |  |
| input_versions | jsonb | no |  |  |
| result | jsonb | no |  |  |
| hits | integer | no | `0` |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `context_cache_key` (project_id, operation, input_hash, standing_hash)
- foreign key `context_cache_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `context_cache_input_hash_check`: `input_hash ~ '^[0-9a-f]{64}$'`
- check `context_cache_standing_hash_check`: `standing_hash ~ '^[0-9a-f]{64}$'`
- index `context_cache_project_created_idx` (project_id, created_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## context_versions

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| kind | text | no |  |  |
| version | bigint | no | `1` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `context_versions_project_kind_key` (project_id, kind)
- check `context_versions_kind_check`: `kind in ('project', 'tasks', 'documents', 'decisions', 'requirements', 'git', 'activity')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_bump` (all): using `organization_id = app.share_organization_id() and project_id = app.current_share_project_id() and kind = 'requirements'`; check `organization_id = app.share_organization_id() and project_id = app.current_share_project_id() and kind = 'requirements'`

## dead_letter_events

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  | → organizations.id |
| project_id | uuid | yes |  |  |
| event_id | uuid | yes |  |  |
| queue | text | no |  |  |
| job_name | text | no |  |  |
| job_data | jsonb | no |  |  |
| error | text | no |  |  |
| attempts | integer | no |  |  |
| replayed_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `dead_letter_events_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `dead_letter_events_event_fk` (event_id, project_id, organization_id) → project_events (id, project_id, organization_id)
- check `dead_letter_events_event_project_check`: `event_id is null or project_id is not null`
- check `dead_letter_events_attempts_check`: `attempts >= 1`
- index `dead_letter_events_organization_idx` (organization_id, created_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## decision_changes

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| decision_id | uuid | no |  |  |
| commit_id | uuid | yes |  |  |
| pull_request_id | uuid | yes |  |  |
| source | text | no | `'manual'` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `decision_changes_decision_commit_key` (decision_id, commit_id)
- unique `decision_changes_decision_pull_request_key` (decision_id, pull_request_id)
- foreign key `decision_changes_decision_fk` (decision_id, project_id, organization_id) → technical_decisions (id, project_id, organization_id)
- foreign key `decision_changes_commit_fk` (commit_id, project_id, organization_id) → commits (id, project_id, organization_id)
- foreign key `decision_changes_pull_request_fk` (pull_request_id, project_id, organization_id) → pull_requests (id, project_id, organization_id)
- check `decision_changes_target_check`: `num_nonnulls(commit_id, pull_request_id) = 1`
- check `decision_changes_source_check`: `source in ('manual', 'adapter', 'agent')`
- index `decision_changes_commit_idx` (commit_id)
- index `decision_changes_pull_request_idx` (pull_request_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## design_reference_comments

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| design_reference_id | uuid | no |  |  |
| author_id | uuid | no |  | → users.id |
| body | text | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `design_reference_comments_reference_fk` (design_reference_id, project_id, organization_id) → design_references (id, project_id, organization_id)
- index `design_reference_comments_reference_idx` (design_reference_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## design_references

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| title | text | no |  |  |
| url | text | no |  |  |
| requirement_id | uuid | yes |  |  |
| task_id | uuid | yes |  |  |
| approval_status | text | no | `'not_requested'` |  |
| version | integer | no | `1` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `design_references_id_project_organization_key` (id, project_id, organization_id)
- foreign key `design_references_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `design_references_requirement_fk` (requirement_id, project_id, organization_id) → requirements (id, project_id, organization_id)
- foreign key `design_references_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `design_references_url_check`: `url ~ '^https?://'`
- check `design_references_approval_status_check`: `approval_status in ('not_requested', 'pending', 'approved', 'rejected')`
- check `design_references_version_check`: `version >= 1`
- index `design_references_project_idx` (project_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## document_links

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| document_id | uuid | no |  |  |
| entity_type | text | no |  |  |
| entity_id | uuid | no |  |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `document_links_document_entity_key` (document_id, entity_type, entity_id)
- foreign key `document_links_document_fk` (document_id, project_id, organization_id) → documents (id, project_id, organization_id)
- check `document_links_entity_type_check`: `entity_type in ('task', 'document', 'requirement', 'decision', 'pull_request', 'commit', 'release')`
- check `document_links_self_check`: `entity_type <> 'document' or entity_id <> document_id`
- index `document_links_entity_idx` (entity_type, entity_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## document_versions

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| document_id | uuid | no |  |  |
| version | integer | no |  |  |
| title | text | no |  |  |
| content | text | no |  |  |
| changed_fields | text[] | no |  |  |
| snapshot | jsonb | no |  |  |
| source_commit | text | yes |  |  |
| changed_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `document_versions_document_version_key` (document_id, version)
- foreign key `document_versions_document_fk` (document_id, project_id, organization_id) → documents (id, project_id, organization_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## documentation_sources

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| provider | text | no |  |  |
| name | text | no |  |  |
| configuration | jsonb | no | `'{}'::jsonb` |  |
| token_key_id | text | no |  |  |
| token_ciphertext | bytea | no |  |  |
| status | text | no | `'pending'` |  |
| last_synced_at | timestamp with time zone | yes |  |  |
| last_error | text | yes |  |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `documentation_sources_id_project_organization_key` (id, project_id, organization_id)
- foreign key `documentation_sources_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `documentation_sources_provider_check`: `provider in ('notion')`
- check `documentation_sources_status_check`: `status in ('pending', 'active', 'error', 'removed')`
- check `documentation_sources_token_key_id_check`: `token_key_id ~ '^[0-9a-f]{16}$'`
- index `documentation_sources_project_idx` (project_id)
- index `documentation_sources_token_key_idx` (token_key_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## documents

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | yes |  |  |
| integration_id | uuid | yes |  |  |
| source | text | no |  |  |
| external_id | text | yes |  |  |
| title | text | no |  |  |
| type | text | no | `'custom'` |  |
| format | text | no | `'markdown'` |  |
| content | text | no | `''` |  |
| origin | text | no | `'platform'` |  |
| visibility | text | no | `'organization'` |  |
| generator | text | yes |  |  |
| source_path | text | yes |  |  |
| source_branch | text | yes |  |  |
| source_commit | text | yes |  |  |
| source_reference | text | yes |  |  |
| source_url | text | yes |  |  |
| source_updated_at | timestamp with time zone | yes |  |  |
| metadata | jsonb | no | `'{}'::jsonb` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| version | integer | no | `1` |  |
| deleted_at | timestamp with time zone | yes |  |  |
| deleted_by | uuid | yes |  | → users.id |
| accepted_by | uuid | yes |  | → users.id |
| accepted_at | timestamp with time zone | yes |  |  |
| source_removed_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `documents_id_project_organization_key` (id, project_id, organization_id)
- unique `documents_project_source_external_key` (project_id, source, external_id)
- foreign key `documents_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `documents_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- foreign key `documents_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- check `documents_type_check`: `type in ('overview', 'architecture', 'requirements', 'specification', 'agent_instructions', 'technical_decision', 'development_notes', 'deployment', 'testing', 'release_notes', 'custom')`
- check `documents_format_check`: `format in ('markdown', 'json', 'text')`
- check `documents_origin_check`: `origin in ('repository', 'external_service', 'platform', 'upload', 'generated', 'agent')`
- check `documents_visibility_check`: `visibility in ('organization', 'project', 'shared', 'private')`
- check `documents_origin_source_check`: `case origin when 'repository' then integration_id is not null and source_path is not null when 'external_service' then true else integration_id is null end`
- check `documents_source_reference_check`: `integration_id is null or (external_id is not null and source_reference is not null)`
- check `documents_generator_check`: `(origin = 'generated') = (generator is not null)`
- check `documents_deleted_check`: `deleted_by is null or deleted_at is not null`
- check `documents_accepted_check`: `accepted_at is null or origin = 'agent'`
- index `documents_project_type_idx` (project_id, type)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, 'document_visibility') and visibility = 'shared' and deleted_at is null`

## implementation_summaries

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| repository_id | uuid | yes |  | → repositories.id |
| summary | text | no |  |  |
| changed_files | text[] | no | `'{}'::text[]` |  |
| pull_request_number | integer | yes |  |  |
| commit_shas | text[] | no | `'{}'::text[]` |  |
| digest | text | no |  |  |
| event_id | uuid | yes |  |  |
| created_via | text | no |  |  |
| created_by | uuid | yes |  | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `implementation_summaries_task_digest_key` (task_id, digest)
- foreign key `implementation_summaries_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `implementation_summaries_created_via_check`: `created_via in ('user', 'agent')`
- check `implementation_summaries_pull_request_check`: `pull_request_number is null or pull_request_number > 0`
- index `implementation_summaries_project_idx` (project_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## integration_secrets

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| integration_id | uuid | no |  |  |
| name | text | no |  |  |
| key_id | text | no |  |  |
| ciphertext | bytea | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `integration_secrets_integration_name_key` (integration_id, name)
- foreign key `integration_secrets_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- check `integration_secrets_name_check`: `name ~ '^[a-z][a-z0-9_]{0,62}$'`
- check `integration_secrets_key_id_check`: `key_id ~ '^[0-9a-f]{16}$'`
- check `integration_secrets_ciphertext_check`: `octet_length(ciphertext) >= 28`
- index `integration_secrets_key_id_idx` (key_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## integration_tokens

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| integration_id | uuid | no |  |  |
| token_hash | text | no |  |  |
| hint | text | no |  |  |
| created_by | uuid | yes | `app.current_user_id()` |  |
| revoked_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `integration_tokens_token_hash_unique` (token_hash)
- foreign key `integration_tokens_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- check `integration_tokens_token_hash_check`: `token_hash ~ '^[0-9a-f]{64}$'`
- index `integration_tokens_integration_idx` (integration_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## invitations

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  | → organizations.id |
| email | text | no |  |  |
| role | text | no |  |  |
| status | text | no | `'pending'` |  |
| token_hash | text | no |  |  |
| invited_by | uuid | yes |  | → users.id |
| sent_at | timestamp with time zone | no | `now()` |  |
| expires_at | timestamp with time zone | no |  |  |
| responded_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `invitations_token_hash_unique` (token_hash)
- unique index `invitations_pending_email_key` (organization_id, lower("email"))
- check `invitations_role_check`: `role in ('owner', 'admin', 'member')`
- check `invitations_status_check`: `status in ('pending', 'accepted', 'declined', 'revoked', 'expired')`
- check `invitations_email_check`: `email = lower(email)`
- check `invitations_expiry_check`: `expires_at > sent_at`
- index `invitations_organization_status_idx` (organization_id, status)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## milestones

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| name | text | no |  |  |
| description | text | yes |  |  |
| target_date | date | yes |  |  |
| status | text | no | `'planned'` |  |
| position | integer | no | `0` |  |
| version | integer | no | `1` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `milestones_id_project_organization_key` (id, project_id, organization_id)
- foreign key `milestones_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `milestones_status_check`: `status in ('planned', 'active', 'completed', 'cancelled')`
- index `milestones_project_idx` (project_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, null)`

## notification_cursors

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| organization_id | uuid | no |  | PK → organizations.id |
| scanned_until | timestamp with time zone | no |  |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## notification_preferences

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| user_id | uuid | no |  | → users.id |
| project_id | uuid | yes |  |  |
| muted | boolean | no | `false` |  |
| disabled_kinds | text[] | no | `'{}'::text[]` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique index `notification_preferences_scope_key` (organization_id, user_id, coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid))
- foreign key `notification_preferences_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `notification_preferences_kinds_check`: `disabled_kinds <@ array['task_assigned', 'task_completed', 'task_blocked', 'pull_request_merged', 'qa_failed', 'requirement_changed', 'approval_pending', 'milestone_changed']::text[]`
- check `notification_preferences_muted_check`: `not muted or project_id is not null`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## notifications

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| user_id | uuid | no |  | → users.id |
| kind | text | no |  |  |
| entity_type | text | no |  |  |
| entity_id | uuid | no |  |  |
| title | text | no |  |  |
| detail | jsonb | no | `'{}'::jsonb` |  |
| actor_id | uuid | yes |  | → users.id |
| source_key | text | no |  |  |
| occurred_at | timestamp with time zone | no |  |  |
| read_at | timestamp with time zone | yes |  |  |
| suppressed | boolean | no | `false` |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `notifications_user_source_key` (user_id, source_key)
- foreign key `notifications_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `notifications_kind_check`: `kind in ('task_assigned', 'task_completed', 'task_blocked', 'pull_request_merged', 'qa_failed', 'requirement_changed', 'approval_pending', 'milestone_changed')`
- index `notifications_user_idx` (organization_id, user_id, occurred_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## organization_members

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  | → organizations.id |
| user_id | uuid | no |  | → users.id |
| role | text | no |  |  |
| status | text | no | `'invited'` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `organization_members_organization_user_key` (organization_id, user_id)
- check `organization_members_role_check`: `role in ('owner', 'admin', 'member')`
- check `organization_members_status_check`: `status in ('invited', 'active', 'suspended')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `own_membership_read` (select): using `user_id = app.current_user_id()`

## organizations

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| name | text | no |  |  |
| slug | text | no |  |  |
| settings | jsonb | no | `'{}'::jsonb` |  |
| version | integer | no | `1` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `organizations_slug_unique` (slug)

Policies:

- `tenant_isolation` (all): using `id = app.current_org_id()`; check `id = app.current_org_id()`
- `member_read` (select): using `exists (select 1 from organization_members m where m.organization_id = organizations.id and m.user_id = app.current_user_id())`
- `share_partner_read` (select): using `exists (select 1 from project_shares s where s.shared_with_organization_id = organizations.id and s.organization_id = app.current_org_id())`
- `share_read` (select): using `id = app.share_organization_id()`

## project_events

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | yes |  |  |
| integration_id | uuid | yes |  |  |
| event_type | text | no |  |  |
| schema_version | integer | no |  |  |
| source_type | text | no |  |  |
| source_name | text | no |  |  |
| adapter_version | text | yes |  |  |
| entity_type | text | no |  |  |
| entity_external_id | text | no |  |  |
| external_event_id | text | no |  |  |
| occurred_at | timestamp with time zone | no |  |  |
| sequence | bigint | yes |  |  |
| payload | jsonb | yes |  |  |
| payload_sha256 | text | no |  |  |
| enqueued_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `project_events_id_project_organization_key` (id, project_id, organization_id)
- unique `project_events_source_event_key` (integration_id, source_name, external_event_id)
- foreign key `project_events_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `project_events_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- foreign key `project_events_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- check `project_events_source_type_check`: `source_type in ('repository_adapter', 'git_provider', 'agent', 'cli', 'manual', 'external_service', 'platform')`
- check `project_events_integration_check`: `integration_id is not null or source_type in ('manual', 'platform', 'agent')`
- check `project_events_schema_version_check`: `schema_version >= 1`
- check `project_events_external_event_id_check`: `char_length(external_event_id) between 1 and 200`
- check `project_events_payload_check`: `jsonb_typeof(payload) = 'object'`
- check `project_events_payload_sha256_check`: `payload_sha256 ~ '^[0-9a-f]{64}$'`
- index `project_events_project_occurred_idx` (project_id, occurred_at)
- index `project_events_organization_created_idx` (organization_id, created_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## project_members

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| user_id | uuid | no |  | → users.id |
| role | text | no |  |  |
| permissions | text[] | no | `'{}'::text[]` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `project_members_project_user_key` (project_id, user_id)
- foreign key `project_members_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `project_members_role_check`: `role in ('manager', 'developer', 'designer', 'qa', 'viewer', 'client')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## project_shares

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| shared_with_organization_id | uuid | no |  | → organizations.id |
| permissions | text[] | no |  |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| revoked_at | timestamp with time zone | yes |  |  |
| revoked_by | uuid | yes |  | → users.id |

Constraints:

- unique index `project_shares_live_key` (project_id, shared_with_organization_id)
- foreign key `project_shares_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `project_shares_other_organization_check`: `shared_with_organization_id <> organization_id`
- check `project_shares_permissions_check`: `cardinality(permissions) >= 1 and permissions <@ array['read_only', 'task_visibility', 'document_visibility', 'approval', 'comment']::text[]`
- check `project_shares_revoked_check`: `revoked_by is null or revoked_at is not null`
- index `project_shares_shared_with_idx` (shared_with_organization_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `shared_with_read` (select): using `shared_with_organization_id = app.current_org_id()`

## projects

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  | → organizations.id |
| name | text | no |  |  |
| description | text | yes |  |  |
| status | text | no | `'planned'` |  |
| visibility | text | no | `'organization'` |  |
| project_manager_id | uuid | yes |  |  |
| start_date | date | yes |  |  |
| target_date | date | yes |  |  |
| settings | jsonb | no | `'{}'::jsonb` |  |
| version | integer | no | `1` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `projects_id_organization_key` (id, organization_id)
- foreign key `projects_project_manager_fk` (organization_id, project_manager_id) → organization_members (organization_id, user_id)
- check `projects_status_check`: `status in ('planned', 'active', 'on_hold', 'completed', 'archived')`
- check `projects_visibility_check`: `visibility in ('organization', 'members')`
- check `projects_dates_check`: `target_date is null or start_date is null or target_date >= start_date`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(id, null)`

## pull_request_status_history

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| pull_request_id | uuid | no |  |  |
| action | text | no |  |  |
| status | text | no |  |  |
| occurred_at | timestamp with time zone | no |  |  |
| event_id | uuid | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `pull_request_status_history_pull_request_fk` (pull_request_id, project_id, organization_id) → pull_requests (id, project_id, organization_id)
- check `pull_request_status_history_action_check`: `action in ('opened', 'updated', 'approved', 'changes_requested', 'merged', 'closed')`
- check `pull_request_status_history_status_check`: `status in ('open', 'closed', 'merged')`
- index `pull_request_status_history_pull_request_idx` (pull_request_id, occurred_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## pull_requests

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| number | integer | no |  |  |
| title | text | no |  |  |
| body | text | no | `''` |  |
| head_branch | text | no |  |  |
| base_branch | text | no |  |  |
| head_sha | text | yes |  |  |
| status | text | no | `'open'` |  |
| author_name | text | yes |  |  |
| author_login | text | yes |  |  |
| merged_at | timestamp with time zone | yes |  |  |
| merge_commit_sha | text | yes |  |  |
| closed_at | timestamp with time zone | yes |  |  |
| url | text | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `pull_requests_id_project_organization_key` (id, project_id, organization_id)
- unique `pull_requests_repository_number_key` (repository_id, number)
- foreign key `pull_requests_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `pull_requests_number_check`: `number >= 1`
- check `pull_requests_status_check`: `status in ('open', 'closed', 'merged')`
- check `pull_requests_merged_check`: `(status = 'merged') = (merged_at is not null)`
- check `pull_requests_head_sha_check`: `head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`
- check `pull_requests_merge_commit_sha_check`: `merge_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`
- index `pull_requests_project_status_idx` (project_id, status)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## qa_results

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | yes |  |  |
| requirement_id | uuid | yes |  |  |
| title | text | no |  |  |
| test_status | text | no | `'planned'` |  |
| result | text | yes |  |  |
| notes | text | no | `''` |  |
| tester_id | uuid | yes | `app.current_user_id()` | → users.id |
| tested_at | timestamp with time zone | yes |  |  |
| bug_task_id | uuid | yes |  |  |
| version | integer | no | `1` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique index `qa_results_bug_task_key` (bug_task_id)
- foreign key `qa_results_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `qa_results_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- foreign key `qa_results_requirement_fk` (requirement_id, project_id, organization_id) → requirements (id, project_id, organization_id)
- foreign key `qa_results_bug_task_fk` (bug_task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `qa_results_bug_check`: `bug_task_id is null or result = 'failed'`
- check `qa_results_version_check`: `version >= 1`
- check `qa_results_target_check`: `task_id is not null or requirement_id is not null`
- check `qa_results_test_status_check`: `test_status in ('planned', 'in_progress', 'completed')`
- check `qa_results_result_check`: `result in ('passed', 'failed', 'blocked', 'skipped')`
- check `qa_results_completed_check`: `(test_status = 'completed') = (result is not null)`
- check `qa_results_tested_at_check`: `test_status <> 'completed' or tested_at is not null`
- index `qa_results_task_idx` (task_id)
- index `qa_results_requirement_idx` (requirement_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## release_commits

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| release_id | uuid | no |  |  |
| sha | text | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `release_commits_repository_sha_key` (repository_id, sha)
- foreign key `release_commits_release_fk` (release_id, project_id, organization_id) → releases (id, project_id, organization_id)
- check `release_commits_sha_check`: `sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`
- index `release_commits_release_idx` (release_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## releases

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| tag | text | no |  |  |
| name | text | yes |  |  |
| published_at | timestamp with time zone | yes |  |  |
| target_commitish | text | yes |  |  |
| target_commit_sha | text | yes |  |  |
| url | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `releases_id_project_organization_key` (id, project_id, organization_id)
- unique `releases_repository_tag_key` (repository_id, tag)
- foreign key `releases_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `releases_tag_check`: `tag <> ''`
- check `releases_target_commit_sha_check`: `target_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, null)`

## repositories

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| provider | text | no |  |  |
| external_id | text | no |  |  |
| url | text | no |  |  |
| default_branch | text | no |  |  |
| integration_status | text | no | `'pending'` |  |
| last_synced_at | timestamp with time zone | yes |  |  |
| version | integer | no | `1` |  |
| removed_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `repositories_id_project_organization_key` (id, project_id, organization_id)
- unique `repositories_project_provider_external_key` (project_id, provider, external_id)
- foreign key `repositories_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `repositories_provider_check`: `provider in ('github', 'gitlab')`
- check `repositories_integration_status_check`: `integration_status in ('pending', 'active', 'paused', 'error')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## repository_integrations

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| adapter_type | text | no |  |  |
| adapter_version | text | no |  |  |
| configuration | jsonb | no | `'{}'::jsonb` |  |
| sync_mode | text | no | `'hybrid'` |  |
| status | text | no | `'pending'` |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `repository_integrations_id_project_organization_key` (id, project_id, organization_id)
- unique `repository_integrations_repository_adapter_key` (repository_id, adapter_type)
- foreign key `repository_integrations_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `repository_integrations_sync_mode_check`: `sync_mode in ('push', 'pull', 'hybrid')`
- check `repository_integrations_status_check`: `status in ('pending', 'active', 'paused', 'error')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## requirement_task_links

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| requirement_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `requirement_task_links_requirement_task_key` (requirement_id, task_id)
- foreign key `requirement_task_links_requirement_fk` (requirement_id, project_id, organization_id) → requirements (id, project_id, organization_id)
- foreign key `requirement_task_links_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- index `requirement_task_links_task_idx` (task_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## requirement_versions

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| requirement_id | uuid | no |  |  |
| version | integer | no |  |  |
| title | text | no |  |  |
| description | text | no |  |  |
| acceptance_criteria | text | no |  |  |
| priority | text | yes |  |  |
| status | text | no |  |  |
| approval_status | text | no | `'not_requested'` |  |
| approved_by | uuid | yes |  | → users.id |
| approved_at | timestamp with time zone | yes |  |  |
| changed_by | uuid | yes | `app.current_user_id()` | → users.id |
| change_request_id | uuid | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `requirement_versions_requirement_version_key` (requirement_id, version)
- foreign key `requirement_versions_requirement_fk` (requirement_id, project_id, organization_id) → requirements (id, project_id, organization_id)
- foreign key `requirement_versions_change_request_fk` (change_request_id, project_id, organization_id) → change_requests (id, project_id, organization_id)
- check `requirement_versions_version_check`: `version >= 1`
- check `requirement_versions_status_check`: `status in ('draft', 'in_review', 'approved', 'implemented', 'verified', 'obsolete')`
- check `requirement_versions_priority_check`: `priority in ('low', 'medium', 'high', 'urgent')`
- check `requirement_versions_approval_status_check`: `approval_status in ('not_requested', 'pending', 'approved', 'rejected')`
- check `requirement_versions_approved_check`: `(approval_status = 'approved') = (approved_at is not null)`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, 'approval') and (approval_status = 'approved' or exists (select 1 from approvals a where a.entity_type = 'requirement' and a.entity_id = requirement_versions.requirement_id and a.entity_version = requirement_versions.version and a.approval_type = 'client'))`

## requirements

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| code | text | no |  |  |
| title | text | no |  |  |
| description | text | no | `''` |  |
| status | text | no | `'draft'` |  |
| version | integer | no | `1` |  |
| priority | text | yes |  |  |
| acceptance_criteria | text | no | `''` |  |
| approval_status | text | no | `'not_requested'` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `requirements_id_project_organization_key` (id, project_id, organization_id)
- unique `requirements_project_code_key` (project_id, code)
- foreign key `requirements_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `requirements_code_check`: `code ~ '^[A-Za-z][A-Za-z0-9_.-]*$'`
- check `requirements_status_check`: `status in ('draft', 'in_review', 'approved', 'implemented', 'verified', 'obsolete')`
- check `requirements_priority_check`: `priority in ('low', 'medium', 'high', 'urgent')`
- check `requirements_approval_status_check`: `approval_status in ('not_requested', 'pending', 'approved', 'rejected')`
- check `requirements_version_check`: `version >= 1`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`
- `share_read` (select): using `app.share_allows(project_id, 'approval') and ( exists (select 1 from requirement_versions v where v.requirement_id = requirements.id and v.approval_status = 'approved') or exists (select 1 from approvals a where a.entity_type = 'requirement' and a.entity_id = requirements.id and a.entity_version = requirements.version and a.approval_type = 'client' and a.status = 'pending'))`

## sessions

RLS: **off**

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| user_id | uuid | no |  | → users.id |
| token | text | no |  |  |
| expires_at | timestamp with time zone | no |  |  |
| ip_address | text | yes |  |  |
| user_agent | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `sessions_token_unique` (token)
- index `sessions_user_idx` (user_id)

## sync_conflicts

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| event_id | uuid | no |  |  |
| entity_type | text | no |  |  |
| entity_external_id | text | no |  |  |
| entity_id | uuid | yes |  |  |
| field | text | no |  |  |
| reason | text | no |  |  |
| owner | text | yes |  |  |
| incoming | jsonb | no |  |  |
| current | jsonb | no |  |  |
| resolved_at | timestamp with time zone | yes |  |  |
| resolved_by | uuid | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `sync_conflicts_event_field_key` (event_id, field)
- foreign key `sync_conflicts_event_fk` (event_id, project_id, organization_id) → project_events (id, project_id, organization_id)
- check `sync_conflicts_resolved_check`: `resolved_at is not null or resolved_by is null`
- index `sync_conflicts_project_open_idx` (project_id, created_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## sync_results

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| event_id | uuid | no |  |  |
| result | text | no |  |  |
| reason | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `sync_results_event_key` (event_id)
- foreign key `sync_results_event_fk` (event_id, project_id, organization_id) → project_events (id, project_id, organization_id)
- check `sync_results_result_check`: `result in ('applied', 'skipped', 'conflict', 'failed')`
- check `sync_results_reason_check`: `result = 'applied' or reason is not null`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## sync_runs

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | no |  |  |
| integration_id | uuid | no |  |  |
| kind | text | no |  |  |
| result | text | no |  |  |
| commit_sha | text | yes |  |  |
| adapter_version | text | no |  |  |
| started_at | timestamp with time zone | no |  |  |
| finished_at | timestamp with time zone | no |  |  |
| counts | jsonb | no | `'{}'::jsonb` |  |
| diagnostics | jsonb | no | `'[]'::jsonb` |  |
| task_sources | jsonb | no | `'[]'::jsonb` |  |
| error | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `sync_runs_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- foreign key `sync_runs_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- check `sync_runs_kind_check`: `kind in ('initial', 'full', 'incremental')`
- check `sync_runs_result_check`: `result in ('succeeded', 'failed')`
- check `sync_runs_error_check`: `(result = 'failed') = (error is not null)`
- check `sync_runs_finished_check`: `finished_at >= started_at`
- index `sync_runs_integration_idx` (integration_id, finished_at)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_branches

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| source | text | no |  |  |
| suppressed | boolean | no | `false` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |
| branch_id | uuid | no |  |  |

Constraints:

- unique `task_branches_task_item_key` (task_id, branch_id)
- foreign key `task_branches_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- foreign key `task_branches_item_fk` (branch_id, project_id, organization_id) → branches (id, project_id, organization_id)
- check `task_branches_source_check`: `source in ('manual', 'adapter', 'branch', 'description', 'message')`
- check `task_branches_suppressed_check`: `not suppressed or source = 'manual'`
- index `task_branches_item_idx` (branch_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_comments

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| author_id | uuid | no |  | → users.id |
| body | text | no |  |  |
| created_via | text | no | `'user'` |  |
| accepted_by | uuid | yes |  | → users.id |
| accepted_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- foreign key `task_comments_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `task_comments_created_via_check`: `created_via in ('user', 'agent')`
- check `task_comments_accepted_check`: `accepted_at is null or created_via = 'agent'`
- index `task_comments_task_idx` (task_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_commits

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| source | text | no |  |  |
| suppressed | boolean | no | `false` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |
| commit_id | uuid | no |  |  |

Constraints:

- unique `task_commits_task_item_key` (task_id, commit_id)
- foreign key `task_commits_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- foreign key `task_commits_item_fk` (commit_id, project_id, organization_id) → commits (id, project_id, organization_id)
- check `task_commits_source_check`: `source in ('manual', 'adapter', 'branch', 'description', 'message')`
- check `task_commits_suppressed_check`: `not suppressed or source = 'manual'`
- index `task_commits_item_idx` (commit_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_dependencies

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| blocking_task_id | uuid | no |  |  |
| blocked_task_id | uuid | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `task_dependencies_pair_key` (blocking_task_id, blocked_task_id)
- foreign key `task_dependencies_blocking_fk` (blocking_task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- foreign key `task_dependencies_blocked_fk` (blocked_task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `task_dependencies_self_check`: `blocking_task_id <> blocked_task_id`
- index `task_dependencies_blocked_idx` (blocked_task_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_pull_requests

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| source | text | no |  |  |
| suppressed | boolean | no | `false` |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |
| pull_request_id | uuid | no |  |  |

Constraints:

- unique `task_pull_requests_task_item_key` (task_id, pull_request_id)
- foreign key `task_pull_requests_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- foreign key `task_pull_requests_item_fk` (pull_request_id, project_id, organization_id) → pull_requests (id, project_id, organization_id)
- check `task_pull_requests_source_check`: `source in ('manual', 'adapter', 'branch', 'description', 'message')`
- check `task_pull_requests_suppressed_check`: `not suppressed or source = 'manual'`
- index `task_pull_requests_item_idx` (pull_request_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_trackers

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| provider | text | no |  |  |
| site | text | yes |  |  |
| email | text | yes |  |  |
| token_key_id | text | no |  |  |
| token_ciphertext | bytea | no |  |  |
| webhook_secret_key_id | text | yes |  |  |
| webhook_secret_ciphertext | bytea | yes |  |  |
| webhook_secret_set_at | timestamp with time zone | yes |  |  |
| created_by | uuid | yes | `app.current_user_id()` | → users.id |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `task_trackers_project_provider_key` (project_id, provider)
- foreign key `task_trackers_project_fk` (project_id, organization_id) → projects (id, organization_id)
- check `task_trackers_provider_check`: `provider in ('linear', 'jira')`
- check `task_trackers_jira_site_check`: `(provider = 'jira') = (site is not null and email is not null)`
- check `task_trackers_token_key_id_check`: `token_key_id ~ '^[0-9a-f]{16}$'`
- check `task_trackers_webhook_secret_check`: `(webhook_secret_key_id is null) = (webhook_secret_ciphertext is null) and (webhook_secret_key_id is null) = (webhook_secret_set_at is null) and (webhook_secret_key_id is null or webhook_secret_key_id ~ '^[0-9a-f]{16}$')`
- index `task_trackers_token_key_idx` (token_key_id)
- index `task_trackers_webhook_secret_key_idx` (webhook_secret_key_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## task_versions

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| task_id | uuid | no |  |  |
| version | integer | no |  |  |
| status | text | no |  |  |
| changed_fields | text[] | no |  |  |
| snapshot | jsonb | no |  |  |
| changed_by | uuid | yes | `app.current_user_id()` | → users.id |
| event_id | uuid | yes |  |  |
| via | text | no | `'user'` |  |
| created_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `task_versions_task_version_key` (task_id, version)
- foreign key `task_versions_event_fk` (event_id, project_id, organization_id) → project_events (id, project_id, organization_id)
- foreign key `task_versions_task_fk` (task_id, project_id, organization_id) → tasks (id, project_id, organization_id)
- check `task_versions_via_check`: `via in ('user', 'agent', 'source')`

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## tasks

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| integration_id | uuid | yes |  |  |
| source | text | no |  |  |
| external_id | text | yes |  |  |
| title | text | no |  |  |
| description | text | yes |  |  |
| type | text | no | `'task'` |  |
| status | text | no | `'backlog'` |  |
| original_status | text | yes |  |  |
| priority | text | yes |  |  |
| labels | text[] | no | `'{}'::text[]` |  |
| assignee_id | uuid | yes |  |  |
| assignee_external_id | text | yes |  |  |
| parent_external_id | text | yes |  |  |
| milestone_id | uuid | yes |  |  |
| start_date | date | yes |  |  |
| due_date | date | yes |  |  |
| source_type | text | no | `'platform'` |  |
| source_path | text | yes |  |  |
| source_reference | text | yes |  |  |
| source_url | text | yes |  |  |
| source_version | text | yes |  |  |
| source_updated_at | timestamp with time zone | yes |  |  |
| version | integer | no | `1` |  |
| agent_changed_at | timestamp with time zone | yes |  |  |
| accepted_by | uuid | yes |  | → users.id |
| accepted_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `tasks_id_project_organization_key` (id, project_id, organization_id)
- unique `tasks_project_source_external_key` (project_id, source, external_id)
- foreign key `tasks_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `tasks_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- foreign key `tasks_milestone_fk` (milestone_id, project_id, organization_id) → milestones (id, project_id, organization_id)
- foreign key `tasks_assignee_fk` (organization_id, assignee_id) → organization_members (organization_id, user_id)
- check `tasks_accepted_check`: `accepted_at is null or agent_changed_at is not null`
- check `tasks_type_check`: `type in ('task', 'bug')`
- check `tasks_status_check`: `status in ('backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled')`
- check `tasks_priority_check`: `priority in ('low', 'medium', 'high', 'urgent')`
- check `tasks_source_type_check`: `(integration_id is null) = (source_type = 'platform')`
- check `tasks_source_reference_check`: `integration_id is null or (external_id is not null and source_reference is not null)`
- check `tasks_dates_check`: `integration_id is not null or start_date is null or due_date is null or due_date >= start_date`

Policies:

- `share_read` (select): using `app.share_allows(project_id, 'task_visibility')`
- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## technical_decisions

RLS: enabled

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| organization_id | uuid | no |  |  |
| project_id | uuid | no |  |  |
| repository_id | uuid | yes |  |  |
| integration_id | uuid | yes |  |  |
| source | text | no |  |  |
| external_id | text | yes |  |  |
| document_id | uuid | yes |  |  |
| title | text | no |  |  |
| context | text | no | `''` |  |
| decision | text | no |  |  |
| consequences | text | no | `''` |  |
| origin | text | no | `'platform'` |  |
| author_id | uuid | yes | `app.current_user_id()` | → users.id |
| author_name | text | yes |  |  |
| source_path | text | yes |  |  |
| source_commit | text | yes |  |  |
| source_reference | text | yes |  |  |
| source_url | text | yes |  |  |
| blob_sha | text | yes |  |  |
| source_removed_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique `technical_decisions_id_project_organization_key` (id, project_id, organization_id)
- unique `technical_decisions_project_source_external_key` (project_id, source, external_id)
- foreign key `technical_decisions_project_fk` (project_id, organization_id) → projects (id, organization_id)
- foreign key `technical_decisions_repository_fk` (repository_id, project_id, organization_id) → repositories (id, project_id, organization_id)
- foreign key `technical_decisions_integration_fk` (integration_id, project_id, organization_id) → repository_integrations (id, project_id, organization_id)
- foreign key `technical_decisions_document_fk` (document_id, project_id, organization_id) → documents (id, project_id, organization_id)
- check `technical_decisions_origin_check`: `origin in ('repository', 'platform', 'agent')`
- check `technical_decisions_origin_source_check`: `(origin = 'repository') = (integration_id is not null)`
- check `technical_decisions_source_reference_check`: `integration_id is null or (external_id is not null and source_reference is not null)`
- check `technical_decisions_author_check`: `origin = 'repository' or author_id is not null`
- index `technical_decisions_project_idx` (project_id)

Policies:

- `tenant_isolation` (all): using `organization_id = app.current_org_id()`; check `organization_id = app.current_org_id()`

## users

RLS: **off**

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| email | text | no |  |  |
| name | text | no |  |  |
| email_verified | boolean | no | `false` |  |
| image | text | yes |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- unique index `users_email_lower_key` (lower("email"))

## verifications

RLS: **off**

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| id | uuid | no | `gen_random_uuid()` | PK |
| identifier | text | no |  |  |
| value | text | no |  |  |
| expires_at | timestamp with time zone | no |  |  |
| created_at | timestamp with time zone | no | `now()` |  |
| updated_at | timestamp with time zone | no | `now()` |  |

Constraints:

- index `verifications_identifier_idx` (identifier)
