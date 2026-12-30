// GitLab webhook → platform events (T-095, FR-4.3, FR-4.10, OQ-173). Pure, and the GitLab counterpart of
// providers/github/mapping.ts: the same delivery yields the same platform events as its GitHub equivalent, so
// nothing past this module knows which provider sent it. A merge request is a `git.pull_request` numbered by its
// `iid`; a push that creates a branch also means `git.branch_created` (GitHub sends a separate `create`). Each
// event's external id derives from the delivery id, so a retried delivery maps to the same ids and is stored once.
import type { MappedEvent } from "../mapped-event.js";

export type MappedGitlabDelivery =
  | {
      kind: "events";
      /** `path_with_namespace`, the repository's external id. */
      repository: string;
      /** GitLab's numeric project id. */
      projectId: number | null;
      events: MappedEvent[];
    }
  | { kind: "ignored"; reason: string };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);

const BRANCH_REF = "refs/heads/";
const ZERO_SHA = /^0{40}$/;

/** GitLab times come as ISO 8601 or as `2026-12-01 10:05:00 UTC`; both become ISO 8601. */
function iso(value: unknown): string | null {
  const s = str(value);
  if (!s) return null;
  const t = new Date(s.replace(/ UTC$/, "Z").replace(/^(\d{4}-\d\d-\d\d) /, "$1T"));
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

/** `merge_request` actions the platform consumes, as `git.pull_request` actions (FR-4.3, OQ-173). */
function mergeRequestAction(attributes: Json): string | null {
  switch (str(attributes.action)) {
    case "open":
      return "opened";
    // A new commit (`oldrev`) or an edit of an open merge request; an edit of a closed one is no reopening.
    case "update":
      return attributes.state === "opened" ? "updated" : null;
    case "reopen":
      return "updated";
    case "approved":
      return "approved";
    case "merge":
      return "merged";
    case "close":
      return "closed";
    default:
      return null;
  }
}

/** Maps one delivery (`X-Gitlab-Event` name, the delivery id, the body). */
export function mapGitlabDelivery(
  event: string,
  delivery: string,
  body: Json,
  receivedAt: Date = new Date(),
): MappedGitlabDelivery {
  const project = obj(body.project);
  const repository = str(project.path_with_namespace);
  if (!repository) return { kind: "ignored", reason: `${event} without a project` };
  const projectId = num(project.id) ?? num(body.project_id);
  const many = (events: MappedEvent[]): MappedGitlabDelivery => ({
    kind: "events",
    repository,
    projectId,
    events,
  });

  switch (event) {
    case "Push Hook": {
      const ref = str(body.ref) ?? "";
      if (!ref.startsWith(BRANCH_REF)) return { kind: "ignored", reason: "push of a tag" };
      const branch = ref.slice(BRANCH_REF.length);
      const before = str(body.before);
      const after = str(body.after);
      const commits = Array.isArray(body.commits) ? body.commits.map(obj) : [];
      const head = commits.find((c) => str(c.id) === after);
      const events: MappedEvent[] = [];
      if (before && ZERO_SHA.test(before) && after && !ZERO_SHA.test(after)) {
        events.push({
          eventType: "git.branch_created",
          entityType: "branch",
          entityExternalId: branch,
          externalEventId: `${delivery}:create`,
          occurredAt: receivedAt.toISOString(),
          payload: { name: branch },
        });
      }
      events.push({
        eventType: "git.push",
        entityType: "branch",
        entityExternalId: branch,
        externalEventId: `${delivery}:push`,
        occurredAt: iso(head?.timestamp) ?? receivedAt.toISOString(),
        // GitLab does not say whether a push was forced: `forced` is left out.
        payload: { ref, before, after, commits: commits.map((c) => str(c.id)) },
      });
      for (const c of commits) {
        const sha = str(c.id);
        if (!sha) continue;
        const files = [
          ...new Set(
            [c.added, c.modified, c.removed].flatMap((l) =>
              Array.isArray(l) ? l.filter((f) => typeof f === "string") : [],
            ),
          ),
        ] as string[];
        const who = obj(c.author);
        events.push({
          eventType: "git.commit_created",
          entityType: "commit",
          entityExternalId: sha,
          externalEventId: `${delivery}:commit:${sha}`,
          occurredAt: iso(c.timestamp) ?? receivedAt.toISOString(),
          payload: {
            sha,
            message: str(c.message) ?? "",
            // A commit's GitLab account is not in the hook; the pusher's is only when they wrote it.
            author: {
              name: str(who.name),
              email: str(who.email),
              login:
                str(who.email) && str(who.email) === str(body.user_email) ? str(body.user_username) : null,
            },
            committed_at: iso(c.timestamp),
            branch,
            changed_files: files,
            ...(str(c.url) ? { url: str(c.url) } : {}),
          },
        });
      }
      return many(events);
    }
    case "Merge Request Hook": {
      const mr = obj(body.object_attributes);
      const action = mergeRequestAction(mr);
      if (!action) return { kind: "ignored", reason: `merge_request.${str(mr.action)}` };
      const user = obj(body.user);
      const lastCommit = str(obj(mr.last_commit).id);
      const occurredAt = iso(mr.updated_at) ?? receivedAt.toISOString();
      return many([
        {
          eventType: "git.pull_request",
          entityType: "pull_request",
          entityExternalId: String(num(mr.iid)),
          externalEventId: delivery,
          occurredAt,
          payload: {
            action,
            number: num(mr.iid),
            title: str(mr.title) ?? "",
            body: str(mr.description),
            head_branch: str(mr.source_branch),
            base_branch: str(mr.target_branch),
            ...(lastCommit ? { head_sha: lastCommit } : {}),
            // Who acted: the author on open, the approver on approval (as GitHub's reviewer), else left out.
            ...(action === "opened" || action === "approved"
              ? { author: { name: str(user.name), login: str(user.username) } }
              : {}),
            url: str(mr.url),
            merged_at: action === "merged" ? (iso(mr.merged_at) ?? occurredAt) : null,
            merge_commit_sha: str(mr.merge_commit_sha),
          },
        },
      ]);
    }
    case "Release Hook": {
      if (str(body.action) !== "create") return { kind: "ignored", reason: `release.${str(body.action)}` };
      const tag = str(body.tag) ?? "";
      const publishedAt = iso(body.released_at) ?? iso(body.created_at) ?? receivedAt.toISOString();
      return many([
        {
          eventType: "git.release",
          entityType: "release",
          entityExternalId: tag,
          externalEventId: delivery,
          occurredAt: publishedAt,
          payload: {
            tag,
            name: str(body.name),
            published_at: publishedAt,
            target_commitish: str(obj(body.commit).id) ?? tag,
            url: str(body.url),
          },
        },
      ]);
    }
    default:
      return { kind: "ignored", reason: event };
  }
}
