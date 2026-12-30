// MCP tools contract 1.1 (docs/fsd/mcp-tools-contract.md; T-063, T-064, FR-8.1, FR-8.2, OQ-020, OQ-143, OQ-146):
// the read and write tools' names, descriptions and input schemas. Inputs are strict, so a misspelt argument is an error, not a silent default. A
// change is a new contract version: additive → minor, anything else → major.
import { z } from "zod";
import { CommitSha } from "../adapter/canonical.js";
import { TASK_PRIORITIES } from "../api/tasks.js";
import { CanonicalTaskStatus } from "../enums.js";

export const MCP_TOOLS_CONTRACT_VERSION = "1.4";

/** Requirement statuses (FR-2.3), as the requirements table holds them. */
export const MCP_REQUIREMENT_STATUSES = [
  "draft",
  "in_review",
  "approved",
  "implemented",
  "verified",
  "obsolete",
] as const;

/** Entities `get_related_entities` starts from. */
export const MCP_RELATED_ENTITY_TYPES = ["task", "requirement", "pull_request", "commit"] as const;

const Id = z.uuid();
const Limit = (max: number) => z.int().min(1).max(max);
const OneOrMany = <T extends z.ZodType>(item: T) => z.union([item, z.array(item).min(1).max(10)]);

export const GetProjectOverviewInput = z.strictObject({ project_id: Id });

export const GetRepositoryContextInput = z.strictObject({
  repository_id: Id,
  /** Also the content of its agent instructions (coding conventions), within the content budget. */
  include_content: z.boolean().optional(),
});

export const GetProjectTasksInput = z.strictObject({
  project_id: Id,
  status: OneOrMany(CanonicalTaskStatus).optional(),
  /** The assignee's user id. */
  assignee: Id.optional(),
  repository_id: Id.optional(),
  /** Title or external id contains. */
  query: z.string().trim().min(1).max(200).optional(),
  limit: Limit(100).optional(),
});

export const GetRecentActivityInput = z.strictObject({
  project_id: Id,
  limit: Limit(50).optional(),
  since: z.iso.datetime({ offset: true }).optional(),
  repository_id: Id.optional(),
});

export const GetProjectRequirementsInput = z.strictObject({
  project_id: Id,
  status: OneOrMany(z.enum(MCP_REQUIREMENT_STATUSES)).optional(),
  /** Only the requirements related to this task (OQ-140). */
  task_id: Id.optional(),
  limit: Limit(50).optional(),
});

export const GetTechnicalDecisionsInput = z.strictObject({
  project_id: Id,
  /** Every word must occur (structured text match, no vectors: BR-018). */
  query: z.string().trim().min(1).max(200).optional(),
  repository_id: Id.optional(),
  include_superseded: z.boolean().optional(),
  limit: Limit(50).optional(),
});

/** By `document_id`, or by `project_id` + `path` (and `repository_id` when several repositories hold the path). */
export const GetDocumentInput = z
  .strictObject({
    document_id: Id.optional(),
    project_id: Id.optional(),
    path: z.string().min(1).max(1000).optional(),
    repository_id: Id.optional(),
  })
  .refine((v) => (v.document_id !== undefined) !== (v.project_id !== undefined && v.path !== undefined), {
    message: "give document_id, or project_id and path",
  });

export const GetRelatedEntitiesInput = z.strictObject({
  entity_type: z.enum(MCP_RELATED_ENTITY_TYPES),
  entity_id: Id,
});

/** The read tools in contract order, with what an agent is told about each. */
export const MCP_READ_TOOLS = {
  get_project_overview: {
    title: "Project overview",
    description:
      "A project's name, status, milestones, task counts by canonical status, repositories, key documents " +
      "(as references) and recent activity. Start here.",
    input: GetProjectOverviewInput,
  },
  get_repository_context: {
    title: "Repository context",
    description:
      "One repository: its documents (agent instructions, architecture, notes, deployment, testing), coding " +
      "conventions, active tasks, recent activity and technical decisions. Read before working in it.",
    input: GetRepositoryContextInput,
  },
  get_project_tasks: {
    title: "Project tasks",
    description:
      "The project's canonical tasks, most recently changed first, filtered by status, assignee or repository.",
    input: GetProjectTasksInput,
  },
  get_recent_activity: {
    title: "Recent activity",
    description: "The project's latest events (task changes, pushes, pull requests, syncs), newest first.",
    input: GetRecentActivityInput,
  },
  get_project_requirements: {
    title: "Project requirements",
    description:
      "The project's requirements with their approved version (what to build against), or those related to one task.",
    input: GetProjectRequirementsInput,
  },
  get_technical_decisions: {
    title: "Technical decisions",
    description:
      "The project's technical decisions whose text matches every word of the query, latest change first.",
    input: GetTechnicalDecisionsInput,
  },
  get_document: {
    title: "Document",
    description: "One document's content, version and provenance, by id or by repository path.",
    input: GetDocumentInput,
  },
  get_related_entities: {
    title: "Related entities",
    description:
      "What a task, requirement, pull request or commit is linked to: requirements, tasks, pull requests, " +
      "commits, QA results, technical decisions and documents.",
    input: GetRelatedEntitiesInput,
  },
} as const;
export type McpReadTool = keyof typeof MCP_READ_TOOLS;
export const MCP_READ_TOOL_NAMES = Object.keys(MCP_READ_TOOLS) as McpReadTool[];

/** Snapshot of every read tool's input (`mcp-tools.schema.json`). */
export const McpReadToolInputs = z.strictObject(
  Object.fromEntries(MCP_READ_TOOL_NAMES.map((name) => [name, MCP_READ_TOOLS[name].input])) as {
    [K in McpReadTool]: (typeof MCP_READ_TOOLS)[K]["input"];
  },
);

const Text = (max: number) => z.string().trim().min(1).max(max);

export const UpdateTaskStatusInput = z.strictObject({
  task_id: Id,
  status: CanonicalTaskStatus,
  /** Added to the task as an agent comment. */
  note: Text(20_000).optional(),
});

export const AddProjectNoteInput = z.strictObject({
  project_id: Id,
  /** Markdown; its first line titles a project note. */
  text: Text(20_000),
  /** A comment on this task of the project instead of a project note. */
  task_id: Id.optional(),
});

export const PublishProgressInput = z.strictObject({
  project_id: Id,
  task_id: Id.optional(),
  summary: Text(10_000),
  /** The status the agent reports; the task's own status changes only through `update_task_status`. */
  status: CanonicalTaskStatus.optional(),
});

export const CreateChangeRequestInput = z.strictObject({
  requirement_id: Id,
  /** Default: the description's first line. */
  title: z.string().trim().min(1).max(500).optional(),
  description: Text(20_000),
  reason: Text(5_000),
  impact: z
    .array(
      z.strictObject({
        entity_type: z.string().min(1).max(50),
        entity_id: Id.optional(),
        note: z.string().max(2_000).optional(),
      }),
    )
    .max(100),
  /** The requirement content asked for (T-081, OQ-176); absent fields stay as they are. */
  proposed: z
    .strictObject({
      title: z.string().trim().min(1).max(500).optional(),
      description: z.string().max(100_000).optional(),
      acceptance_criteria: z.string().max(100_000).optional(),
      priority: z.enum(TASK_PRIORITIES).nullable().optional(),
    })
    .optional(),
});

export const SubmitImplementationSummaryInput = z.strictObject({
  task_id: Id,
  summary: Text(10_000),
  changed_files: z.array(z.string().min(1).max(1_000)).max(5_000),
  /** The pull request's number in the task's repository. */
  pull_request: z.int().min(1).optional(),
  /** Shas of the commits that implement it (T-065, FR-8.7). */
  commits: z.array(CommitSha).max(1_000).optional(),
});

/** Write tools (T-064, FR-8.2): a `write` token only; every write is audited and agent-generated (BR-012). */
export const MCP_WRITE_TOOLS = {
  update_task_status: {
    title: "Update task status",
    description:
      "Set a task's status, optionally with a note. Refused when the task's source (e.g. its backlog file) owns " +
      "the status: change it there. The change stays agent-generated until a person accepts it.",
    input: UpdateTaskStatusInput,
  },
  add_project_note: {
    title: "Add project note",
    description:
      "Add a note to the project (an agent document, `development_notes`), or with task_id a comment on that task.",
    input: AddProjectNoteInput,
  },
  publish_progress: {
    title: "Publish progress",
    description: "Publish a progress update on the project's activity timeline, optionally about one task.",
    input: PublishProgressInput,
  },
  create_change_request: {
    title: "Create change request",
    description:
      "Propose a change to a requirement with an approved version: description, reason, impact and the content " +
      "asked for. Stored as a draft change request, agent-generated, until a person submits it.",
    input: CreateChangeRequestInput,
  },
  submit_implementation_summary: {
    title: "Submit implementation summary",
    description:
      "Report what was implemented for a task: summary, changed files, and the pull request and commits, if any. " +
      "The same summary sent again is stored once.",
    input: SubmitImplementationSummaryInput,
  },
} as const;
export type McpWriteTool = keyof typeof MCP_WRITE_TOOLS;
export const MCP_WRITE_TOOL_NAMES = Object.keys(MCP_WRITE_TOOLS) as McpWriteTool[];

/** Snapshot of every write tool's input (`mcp-write-tools.schema.json`). */
export const McpWriteToolInputs = z.strictObject(
  Object.fromEntries(MCP_WRITE_TOOL_NAMES.map((name) => [name, MCP_WRITE_TOOLS[name].input])) as {
    [K in McpWriteTool]: (typeof MCP_WRITE_TOOLS)[K]["input"];
  },
);

/** Codes of a tool error (`isError` result): `{ error, message }` in its text content. */
export const MCP_TOOL_ERROR_CODES = [
  "forbidden",
  "not_found",
  "invalid_arguments",
  "ambiguous",
  /** A write to a field the record's source owns (FR-8.3). */
  "source_owned",
  /** The tool exists but not yet in this release. */
  "unavailable",
  "internal",
] as const;
export type McpToolErrorCode = (typeof MCP_TOOL_ERROR_CODES)[number];
