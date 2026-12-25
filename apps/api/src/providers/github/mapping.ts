// GitHub webhook → platform events (T-040, FR-4.3; github-integration.md §Mapping). Pure: one delivery in, the
// events it means out, each with a stable external event id derived from `X-GitHub-Delivery`, so a redelivery
// maps to the same ids and is stored once. A push means one `git.push` and one `git.commit_created` per commit
// (T-024 note): the delivery id gets a per-event suffix. Events and actions the platform does not consume map to
// nothing.
import { type EventEntityType, type EventType, payloadSchemaFor } from "@pip/contracts";

/** A platform event a delivery maps to, before it is tied to an organization's integration. */
export interface MappedEvent {
  eventType: EventType;
  entityType: EventEntityType;
  entityExternalId: string;
  /** `<delivery>` or `<delivery>:<suffix>`; at most 200 characters. */
  externalEventId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

/** What `installation` and `installation_repositories` deliveries say: repositories the App gained or lost. */
export interface InstallationChange {
  installationId: number;
  account: string | null;
  added: { id: number; fullName: string }[];
  removed: { id: number; fullName: string }[];
}

export type MappedDelivery =
  | { kind: "events"; repository: string; events: MappedEvent[] }
  | { kind: "installation"; change: InstallationChange }
  | { kind: "ignored"; reason: string };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);

const BRANCH_REF = "refs/heads/";

function author(user: Json): { name: string | null; login: string | null } {
  return { name: str(user.name) ?? null, login: str(user.login) };
}

function pullRequestPayload(pr: Json, action: string): Json {
  const head = obj(pr.head);
  const base = obj(pr.base);
  return {
    action,
    number: num(pr.number),
    title: str(pr.title) ?? "",
    body: str(pr.body),
    head_branch: str(head.ref),
    base_branch: str(base.ref),
    ...(str(head.sha) ? { head_sha: str(head.sha) } : {}),
    author: author(obj(pr.user)),
    url: str(pr.html_url),
    merged_at: str(pr.merged_at),
    merge_commit_sha: str(pr.merge_commit_sha),
  };
}

/** `pull_request` actions the platform consumes, as `git.pull_request` actions (FR-4.3). */
function pullRequestAction(action: string | null, pr: Json): string | null {
  switch (action) {
    case "opened":
      return "opened";
    // An edit of a closed pull request would read as a reopening: `updated` means open (OQ-142).
    case "edited":
      return pr.state === "closed" ? null : "updated";
    case "synchronize":
    case "reopened":
      return "updated";
    case "closed":
      return pr.merged === true ? "merged" : "closed";
    default:
      return null;
  }
}

function repositories(list: unknown): { id: number; fullName: string }[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) => {
    const id = num(obj(r).id);
    const fullName = str(obj(r).full_name);
    return id !== null && fullName ? [{ id, fullName }] : [];
  });
}

/** Maps one delivery. `receivedAt` stands in for events GitHub sends without a time (`create`). */
export function mapGithubDelivery(
  event: string,
  delivery: string,
  body: Json,
  receivedAt: Date = new Date(),
): MappedDelivery {
  const action = str(body.action);
  const installation = obj(body.installation);
  const installationId = num(installation.id);

  if (event === "installation" || event === "installation_repositories") {
    if (installationId === null) return { kind: "ignored", reason: "no installation id" };
    const account = str(obj(installation.account).login);
    if (event === "installation") {
      // `created` lists every repository the App was installed on; `deleted` every one it loses.
      const all = repositories(body.repositories);
      if (action === "created")
        return { kind: "installation", change: { installationId, account, added: all, removed: [] } };
      if (action === "deleted")
        return { kind: "installation", change: { installationId, account, added: [], removed: all } };
      return { kind: "ignored", reason: `installation.${action}` };
    }
    if (action !== "added" && action !== "removed") return { kind: "ignored", reason: `${event}.${action}` };
    return {
      kind: "installation",
      change: {
        installationId,
        account,
        added: repositories(body.repositories_added),
        removed: repositories(body.repositories_removed),
      },
    };
  }

  const repository = str(obj(body.repository).full_name);
  if (!repository) return { kind: "ignored", reason: `${event} without a repository` };
  const one = (e: MappedEvent): MappedDelivery => ({ kind: "events", repository, events: [e] });

  switch (event) {
    case "create": {
      if (body.ref_type !== "branch" || !str(body.ref)) return { kind: "ignored", reason: "create of a tag" };
      const name = str(body.ref) as string;
      return one({
        eventType: "git.branch_created",
        entityType: "branch",
        entityExternalId: name,
        externalEventId: delivery,
        occurredAt: receivedAt.toISOString(),
        payload: { name },
      });
    }
    case "push": {
      const ref = str(body.ref) ?? "";
      // Tag pushes are left to `release` (OQ-018); a deleted branch carries no commits to record.
      if (!ref.startsWith(BRANCH_REF)) return { kind: "ignored", reason: "push of a tag" };
      const branch = ref.slice(BRANCH_REF.length);
      const commits = Array.isArray(body.commits) ? body.commits.map(obj) : [];
      const headTime = str(obj(body.head_commit).timestamp);
      const events: MappedEvent[] = [
        {
          eventType: "git.push",
          entityType: "branch",
          entityExternalId: branch,
          externalEventId: `${delivery}:push`,
          occurredAt: headTime ?? receivedAt.toISOString(),
          payload: {
            ref,
            before: str(body.before),
            after: str(body.after),
            forced: body.forced === true,
            commits: commits.map((c) => str(c.id)),
          },
        },
      ];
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
          occurredAt: str(c.timestamp) ?? receivedAt.toISOString(),
          payload: {
            sha,
            message: str(c.message) ?? "",
            author: { name: str(who.name), email: str(who.email), login: str(who.username) },
            committed_at: str(c.timestamp),
            branch,
            changed_files: files,
            ...(str(c.url) ? { url: str(c.url) } : {}),
          },
        });
      }
      return { kind: "events", repository, events };
    }
    case "pull_request": {
      const pr = obj(body.pull_request);
      const mapped = pullRequestAction(action, pr);
      if (!mapped) return { kind: "ignored", reason: `pull_request.${action}` };
      return one({
        eventType: "git.pull_request",
        entityType: "pull_request",
        entityExternalId: String(num(pr.number)),
        externalEventId: delivery,
        occurredAt: str(pr.updated_at) ?? receivedAt.toISOString(),
        payload: pullRequestPayload(pr, mapped),
      });
    }
    case "pull_request_review": {
      const review = obj(body.review);
      const state = str(review.state);
      if (action !== "submitted" || (state !== "approved" && state !== "changes_requested")) {
        return { kind: "ignored", reason: `pull_request_review.${action} ${state}` };
      }
      const pr = obj(body.pull_request);
      return one({
        eventType: "git.pull_request",
        entityType: "pull_request",
        entityExternalId: String(num(pr.number)),
        externalEventId: delivery,
        occurredAt: str(review.submitted_at) ?? receivedAt.toISOString(),
        payload: {
          ...pullRequestPayload(pr, state),
          // The reviewer, not the author, acted; the reviewed commit is the head that counts.
          author: author(obj(review.user)),
          ...(str(review.commit_id) ? { head_sha: str(review.commit_id) } : {}),
        },
      });
    }
    case "release": {
      if (action !== "published") return { kind: "ignored", reason: `release.${action}` };
      const release = obj(body.release);
      const tag = str(release.tag_name) ?? "";
      return one({
        eventType: "git.release",
        entityType: "release",
        entityExternalId: tag,
        externalEventId: delivery,
        occurredAt: str(release.published_at) ?? receivedAt.toISOString(),
        payload: {
          tag,
          name: str(release.name),
          published_at: str(release.published_at),
          target_commitish: str(release.target_commitish),
          url: str(release.html_url),
        },
      });
    }
    default:
      return { kind: "ignored", reason: event };
  }
}

/** The events whose payload fails its v1 schema, with the first problem; such events are not stored. */
export function invalidPayloads(events: MappedEvent[]): { event: MappedEvent; problem: string }[] {
  return events.flatMap((event) => {
    const result = payloadSchemaFor(event.eventType, 1)?.safeParse(event.payload);
    if (!result || result.success) return [];
    const issue = result.error.issues[0];
    return [{ event, problem: `${issue?.path.join(".")}: ${issue?.message}` }];
  });
}
