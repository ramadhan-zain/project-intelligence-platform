// REST context routes (T-066, FR-8.4, NFR-11, OQ-148): one GET per read tool of the MCP tools contract, under
// `/api/projects/:projectId/context`, answering the same payload as the tool for the same arguments. Answer
// schemas describe the context engine's output (OQ-140); the query parameters are the tool's arguments.
import { z } from "zod";
import { CanonicalTaskStatus, DocumentCategory } from "../enums.js";
import { MCP_RELATED_ENTITY_TYPES, MCP_REQUIREMENT_STATUSES } from "../mcp/tools.js";
import { repeated } from "./list.js";
import { defineRoute } from "./route.js";

const Id = z.uuid();
const Iso = z.string();
const ProjectParams = z.object({ projectId: Id });
const Flag = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();
const Limit = (max: number) => z.coerce.number().int().min(1).max(max).optional();

export const ContextAuthority = z.enum(["authoritative", "generated", "agent_generated"]);
export const ContextProvenance = z.object({
  authority: ContextAuthority,
  source: z.object({
    type: z.string(),
    name: z.string().nullable().optional(),
    repository: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    commit: z.string().nullable().optional(),
  }),
});

const bounded = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), truncated: z.boolean() });

export const ContextTask = z.object({
  id: Id,
  external_id: z.string().nullable(),
  title: z.string(),
  type: z.string(),
  status: CanonicalTaskStatus,
  original_status: z.string().nullable(),
  priority: z.string().nullable(),
  assignee: z.string().nullable(),
  milestone: z.string().nullable(),
  repository: z.string().nullable(),
  due_date: z.string().nullable(),
  is_blocked: z.boolean(),
  description_excerpt: z.string().nullable(),
  updated_at: Iso,
  provenance: ContextProvenance,
});

export const ContextDocument = z.object({
  id: Id,
  title: z.string(),
  category: DocumentCategory,
  repository: z.string().nullable(),
  path: z.string().nullable(),
  version: z.number().int(),
  updated_at: Iso,
  provenance: ContextProvenance,
  content: z.string().optional(),
  content_truncated: z.boolean().optional(),
});

export const ContextActivity = z.object({
  id: Id,
  occurred_at: Iso,
  event_type: z.string(),
  entity_type: z.string(),
  entity: z.string(),
  title: z.string().nullable(),
  repository: z.string().nullable(),
  provenance: ContextProvenance,
});

export const ContextDecision = z.object({
  id: Id,
  external_id: z.string().nullable(),
  title: z.string(),
  decision_excerpt: z.string(),
  repository: z.string().nullable(),
  document_id: Id.nullable(),
  superseded: z.boolean(),
  updated_at: Iso,
  provenance: ContextProvenance,
});

export const ContextRequirement = z.object({
  id: Id,
  code: z.string(),
  title: z.string(),
  status: z.string(),
  approval_status: z.string(),
  version: z.number().int(),
  priority: z.string().nullable(),
  related_by: z.array(z.enum(["link", "qa_result", "design_reference", "document", "mention"])),
  approved: z
    .object({
      version: z.number().int(),
      title: z.string(),
      description_excerpt: z.string(),
      acceptance_criteria: z.string(),
      approved_at: Iso.nullable(),
    })
    .nullable(),
  provenance: ContextProvenance,
});

export const ContextRepository = z.object({
  id: Id,
  name: z.string(),
  full_name: z.string(),
  default_branch: z.string(),
  integration_status: z.string(),
  last_synced_at: Iso.nullable(),
});

export const ContextOverview = z.object({
  project: z.object({
    id: Id,
    name: z.string(),
    description_excerpt: z.string().nullable(),
    status: z.string(),
    start_date: z.string().nullable(),
    target_date: z.string().nullable(),
    project_manager: z.string().nullable(),
    last_activity_at: Iso,
  }),
  milestones: z.array(
    z.object({
      id: Id,
      name: z.string(),
      status: z.string(),
      target_date: z.string().nullable(),
      done: z.number().int(),
      total: z.number().int(),
    }),
  ),
  task_counts: z.record(CanonicalTaskStatus, z.number().int()).nullable(),
  repositories: bounded(ContextRepository),
  documents: bounded(ContextDocument),
  active_tasks: bounded(ContextTask).nullable(),
  known_issues: bounded(ContextTask).nullable(),
  recent_activity: bounded(ContextActivity).nullable(),
  /** Sections the caller's grants do not reach (each null above). */
  omitted: z.array(z.string()),
});

export const ContextRepositoryAnswer = z.object({
  repository: ContextRepository,
  documents: bounded(ContextDocument),
  conventions: z.array(ContextDocument),
  active_tasks: bounded(ContextTask).nullable(),
  recent_activity: bounded(ContextActivity).nullable(),
  decisions: bounded(ContextDecision).nullable(),
  omitted: z.array(z.string()),
});

const Related = { id: Id, linked_by: z.string().optional(), provenance: ContextProvenance };
export const ContextRelated = z.object({
  entity: z.object({ type: z.enum(MCP_RELATED_ENTITY_TYPES), id: Id, label: z.string() }),
  tasks: z
    .array(
      z.object({ ...Related, external_id: z.string().nullable(), title: z.string(), status: z.string() }),
    )
    .nullable(),
  requirements: bounded(ContextRequirement).nullable(),
  pull_requests: z
    .array(
      z.object({
        ...Related,
        number: z.number().int(),
        title: z.string(),
        status: z.string(),
        repository: z.string(),
        url: z.string(),
      }),
    )
    .nullable(),
  commits: z
    .array(
      z.object({
        ...Related,
        sha: z.string(),
        message_excerpt: z.string(),
        repository: z.string(),
        url: z.string().nullable(),
      }),
    )
    .nullable(),
  qa_results: z
    .array(
      z.object({
        ...Related,
        title: z.string(),
        test_status: z.string(),
        result: z.string().nullable(),
        tested_at: Iso.nullable(),
      }),
    )
    .nullable(),
  decisions: z
    .array(z.object({ ...Related, external_id: z.string().nullable(), title: z.string() }))
    .nullable(),
  documents: z.array(z.object({ ...Related, title: z.string() })),
  omitted: z.array(z.string()),
});

// --- queries: the tool's arguments as query parameters ---

export const ContextRepositoryQuery = z.object({ include_content: Flag });
export const ContextTasksQuery = z.object({
  status: repeated(CanonicalTaskStatus).optional(),
  assignee: Id.optional(),
  repository_id: Id.optional(),
  query: z.string().trim().min(1).max(200).optional(),
  limit: Limit(100),
});
export const ContextActivityQuery = z.object({
  limit: Limit(50),
  since: z.iso.datetime({ offset: true }).optional(),
  repository_id: Id.optional(),
});
export const ContextRequirementsQuery = z.object({
  status: repeated(z.enum(MCP_REQUIREMENT_STATUSES)).optional(),
  task_id: Id.optional(),
  limit: Limit(50),
});
export const ContextDecisionsQuery = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  repository_id: Id.optional(),
  include_superseded: Flag,
  limit: Limit(50),
});
export const ContextDocumentByPathQuery = z.object({
  path: z.string().min(1).max(1000),
  repository_id: Id.optional(),
});

const errors = ["validation_failed", "unauthorized", "forbidden", "not_found"] as const;
const base = "/api/projects/:projectId/context";

export const getContextOverviewRoute = defineRoute({
  method: "GET",
  path: `${base}/overview`,
  operationId: "getContextOverview",
  summary: "The project at a glance, bounded (MCP get_project_overview)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  responses: { 200: ContextOverview },
  errors: [...errors],
});

export const getContextRepositoryRoute = defineRoute({
  method: "GET",
  path: `${base}/repositories/:repositoryId`,
  operationId: "getContextRepository",
  summary: "What to read before working in one repository of the project (MCP get_repository_context)",
  tag: "context",
  auth: "member",
  params: ProjectParams.extend({ repositoryId: Id }),
  query: ContextRepositoryQuery,
  responses: { 200: ContextRepositoryAnswer },
  errors: [...errors],
});

export const getContextTasksRoute = defineRoute({
  method: "GET",
  path: `${base}/tasks`,
  operationId: "getContextTasks",
  summary: "Tasks by status, assignee, repository or words, bounded (MCP get_project_tasks)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  query: ContextTasksQuery,
  responses: { 200: bounded(ContextTask) },
  errors: [...errors],
});

export const getContextActivityRoute = defineRoute({
  method: "GET",
  path: `${base}/activity`,
  operationId: "getContextActivity",
  summary: "The latest changes, pushes and pull requests, bounded (MCP get_recent_activity)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  query: ContextActivityQuery,
  responses: { 200: bounded(ContextActivity) },
  errors: [...errors],
});

export const getContextRequirementsRoute = defineRoute({
  method: "GET",
  path: `${base}/requirements`,
  operationId: "getContextRequirements",
  summary: "Requirements with their approved version, or those of one task (MCP get_project_requirements)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  query: ContextRequirementsQuery,
  responses: { 200: bounded(ContextRequirement) },
  errors: [...errors],
});

export const getContextDecisionsRoute = defineRoute({
  method: "GET",
  path: `${base}/decisions`,
  operationId: "getContextDecisions",
  summary: "Technical decisions matching every word of a query (MCP get_technical_decisions)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  query: ContextDecisionsQuery,
  responses: { 200: bounded(ContextDecision) },
  errors: [...errors],
});

export const getContextDocumentRoute = defineRoute({
  method: "GET",
  path: `${base}/documents/:documentId`,
  operationId: "getContextDocument",
  summary: "One document of the project with its content, within the budget (MCP get_document by id)",
  tag: "context",
  auth: "member",
  params: ProjectParams.extend({ documentId: Id }),
  responses: { 200: ContextDocument },
  errors: [...errors],
});

export const getContextDocumentByPathRoute = defineRoute({
  method: "GET",
  path: `${base}/documents`,
  operationId: "getContextDocumentByPath",
  summary: "One document by its path in a repository of the project (MCP get_document by path)",
  tag: "context",
  auth: "member",
  params: ProjectParams,
  query: ContextDocumentByPathQuery,
  responses: { 200: ContextDocument },
  errors: [...errors, "ambiguous"],
});

export const getContextRelatedRoute = defineRoute({
  method: "GET",
  path: `${base}/related/:entityType/:entityId`,
  operationId: "getContextRelated",
  summary:
    "What a task, requirement, pull request or commit of the project is linked to (MCP get_related_entities)",
  tag: "context",
  auth: "member",
  params: ProjectParams.extend({ entityType: z.enum(MCP_RELATED_ENTITY_TYPES), entityId: Id }),
  responses: { 200: ContextRelated },
  errors: [...errors],
});

/** Each read tool of the MCP tools contract and its REST route (the parity test walks this). */
export const CONTEXT_ROUTES = [
  getContextOverviewRoute,
  getContextRepositoryRoute,
  getContextTasksRoute,
  getContextActivityRoute,
  getContextRequirementsRoute,
  getContextDecisionsRoute,
  getContextDocumentRoute,
  getContextDocumentByPathRoute,
  getContextRelatedRoute,
] as const;
