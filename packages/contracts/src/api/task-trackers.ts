// Task tracker credentials of a project (T-124, FR-13.1; OQ-188): the Linear API key, or the Jira site, account
// email and API token, that the worker reads a repository's tasks with when its `.project-sync.yaml` says
// `tasks.source: linear` or `jira`. One per provider per project. The token is written, never answered back; the
// site is set here and never by a repository file, so a token is only ever sent to the host a manager named.
// Owners, admins and the project's managers list, set and remove them; setting and removing are audited. They also
// set the tracker's webhook signing secret (T-128, OQ-189), with which `POST /api/webhooks/<provider>/<project id>`
// verifies a delivery before it queues the incremental sync of the repositories reading that tracker.
import { z } from "zod";
import { defineRoute } from "./route.js";

export const TASK_TRACKER_PROVIDERS = ["linear", "jira"] as const;
export const TaskTrackerProvider = z.enum(TASK_TRACKER_PROVIDERS);
export type TaskTrackerProvider = z.infer<typeof TaskTrackerProvider>;

const ProjectParams = z.object({ projectId: z.uuid() });
const TrackerParams = z.object({ projectId: z.uuid(), provider: TaskTrackerProvider });

/** A Jira Cloud or Data Center base URL: `https://`, no path beyond `/`, no query, no credentials. */
const JiraSite = z
  .url({ protocol: /^https$/ })
  .max(500)
  .refine((value) => {
    const url = new URL(value);
    return url.username === "" && url.password === "" && url.search === "" && url.hash === "";
  }, "Expected a site like https://acme.atlassian.net")
  .transform((value) => value.replace(/\/+$/, ""));

const Token = z.string().trim().min(1).max(500);

export const TaskTracker = z.object({
  project_id: z.uuid(),
  provider: TaskTrackerProvider,
  /** Jira only: the site its issues are read from. */
  site: z.string().nullable(),
  /** Jira only: the account the API token belongs to. */
  email: z.string().nullable(),
  updated_at: z.iso.datetime({ offset: true }),
  /** When the webhook signing secret was set; null while no webhook is accepted (T-128). */
  webhook_secret_set_at: z.iso.datetime({ offset: true }).nullable(),
});
export type TaskTracker = z.infer<typeof TaskTracker>;

/** Linear: a personal API key. Jira: site, account email and API token. The token is stored encrypted. */
export const SetTaskTrackerBody = z.union([
  z.strictObject({ token: Token }),
  z.strictObject({ site: JiraSite, email: z.email().max(320), token: Token }),
]);
export type SetTaskTrackerBody = z.infer<typeof SetTaskTrackerBody>;

/** The signing secret Linear shows for the webhook, or the secret given to Jira's; stored encrypted. */
export const SetTaskTrackerWebhookBody = z.strictObject({ secret: z.string().trim().min(16).max(500) });
export type SetTaskTrackerWebhookBody = z.infer<typeof SetTaskTrackerWebhookBody>;

export const listTaskTrackersRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/task-trackers",
  operationId: "listTaskTrackers",
  summary: "The project's Linear and Jira credentials, without their tokens (manager)",
  tag: "repositories",
  auth: "member",
  params: ProjectParams,
  responses: { 200: z.object({ items: z.array(TaskTracker) }) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const setTaskTrackerRoute = defineRoute({
  method: "PUT",
  path: "/api/projects/:projectId/task-trackers/:provider",
  operationId: "setTaskTracker",
  summary:
    "Set or replace the Linear or Jira credentials repositories with that task source are read with; audited (FR-13.1)",
  tag: "repositories",
  auth: "member",
  params: TrackerParams,
  body: SetTaskTrackerBody,
  responses: { 200: TaskTracker },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "unavailable"],
});

export const removeTaskTrackerRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/task-trackers/:provider",
  operationId: "removeTaskTracker",
  summary: "Remove the credentials: the next sync reports them missing, the tasks read before stay; audited",
  tag: "repositories",
  auth: "member",
  params: TrackerParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const setTaskTrackerWebhookRoute = defineRoute({
  method: "PUT",
  path: "/api/projects/:projectId/task-trackers/:provider/webhook",
  operationId: "setTaskTrackerWebhook",
  summary:
    "Set or replace the tracker's webhook signing secret; signed deliveries then queue an incremental sync; audited (FR-3.16)",
  tag: "repositories",
  auth: "member",
  params: TrackerParams,
  body: SetTaskTrackerWebhookBody,
  responses: { 200: TaskTracker },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "unavailable"],
});

export const removeTaskTrackerWebhookRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/task-trackers/:provider/webhook",
  operationId: "removeTaskTrackerWebhook",
  summary:
    "Remove the webhook signing secret: deliveries are refused, the consistency pull still reads; audited",
  tag: "repositories",
  auth: "member",
  params: TrackerParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const TASK_TRACKER_ROUTES = [
  listTaskTrackersRoute,
  setTaskTrackerRoute,
  removeTaskTrackerRoute,
  setTaskTrackerWebhookRoute,
  removeTaskTrackerWebhookRoute,
] as const;
