// Implementation summaries (T-065, FR-8.7, OQ-149): what was implemented for a task, linked to the task, its pull
// request and commits. The same summary through REST, MCP (`submit_implementation_summary`) or an
// `implementation.summary` event is one record. Anyone who reads the task reads them; `task.write` submits one. A
// submission with an API token is an agent's (`agent_generated`).
import { z } from "zod";
import { CommitSha } from "../adapter/canonical.js";
import { defineRoute } from "./route.js";

const TaskParams = z.object({ taskId: z.uuid() });

export const SubmitImplementationSummaryBody = z.object({
  summary: z.string().trim().min(1).max(10_000),
  changed_files: z.array(z.string().min(1).max(1_000)).max(5_000).default([]),
  /** The pull request's number in the task's repository. */
  pull_request: z.int().min(1).optional(),
  commits: z.array(CommitSha).max(1_000).default([]),
});
export type SubmitImplementationSummaryBody = z.infer<typeof SubmitImplementationSummaryBody>;

export const ImplementationSummary = z.object({
  id: z.uuid(),
  task_id: z.uuid(),
  summary: z.string(),
  changed_files: z.array(z.string()),
  /** The pull request it names; `id` null until the platform has it. */
  pull_request: z
    .object({
      number: z.int(),
      id: z.uuid().nullable(),
      title: z.string().nullable(),
      status: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  /** The commits it names; `id` null until the platform has the commit. */
  commits: z.array(z.object({ sha: z.string(), id: z.uuid().nullable(), url: z.string().nullable() })),
  /** Submitted by an AI agent (MCP, an API token, a hook event; BR-012). */
  agent_generated: z.boolean(),
  created_at: z.iso.datetime({ offset: true }),
});
export type ImplementationSummary = z.infer<typeof ImplementationSummary>;

export const ImplementationSummaryList = z.object({ items: z.array(ImplementationSummary) });
export type ImplementationSummaryList = z.infer<typeof ImplementationSummaryList>;

export const listImplementationSummariesRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId/implementation-summaries",
  operationId: "listImplementationSummaries",
  summary: "The task's implementation summaries, newest first, with their pull request and commits (FR-8.7)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  responses: { 200: ImplementationSummaryList },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const submitImplementationSummaryRoute = defineRoute({
  method: "POST",
  path: "/api/tasks/:taskId/implementation-summaries",
  operationId: "submitImplementationSummary",
  summary:
    "Publish what was implemented for the task; the same summary again answers the stored one (task.write; FR-8.7, OQ-149)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  body: SubmitImplementationSummaryBody,
  responses: { 200: ImplementationSummary, 201: ImplementationSummary },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const IMPLEMENTATION_SUMMARY_ROUTES = [
  listImplementationSummariesRoute,
  submitImplementationSummaryRoute,
] as const;
