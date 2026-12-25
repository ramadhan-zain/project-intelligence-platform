// Release events (T-044, FR-4.3, FR-4.9, OQ-018, OQ-039, OQ-145): `git.release` stores the release and records
// which of the repository's known, not yet released shas (commits, merge commits, merged branch heads) are
// reachable from its tag. Reachability is the provider's: the commits it lists from the tag back to the oldest
// candidate. A sha is recorded with the first release found to contain it, so a later release never claims work an
// earlier one shipped. A task's released state is derived from these rows when it is read (OQ-103).
import type { GitReleasePayloadV1 } from "@pip/contracts";
import {
  getSyncTarget,
  type ProjectEvent,
  recordReleaseCommits,
  type TenantTransaction,
  unreleasedShas,
  upsertRelease,
} from "@pip/db";
import type { ReaderFactory } from "../sync/reader.js";
import { gitScope } from "./git-push.js";
import type { Outcome } from "./outcome.js";

/** The part of a repository reader release detection uses: commits reachable from a ref, newest first. */
export interface ReleaseReader {
  listCommits(ref: string, options: { since: Date; limit: number }): Promise<{ sha: string }[]>;
}

/** Opens the reader of the event's repository; null when the worker has none for its provider. */
export type ReleaseReaderFor = (tx: TenantTransaction, event: ProjectEvent) => Promise<ReleaseReader | null>;

/** Release detection through the worker's repository readers: the event's integration names the repository. */
export function releaseReaderFrom(readerFor: ReaderFactory): ReleaseReaderFor {
  return async (tx, event) => {
    if (!event.integrationId) return null;
    const target = await getSyncTarget(tx, event.integrationId);
    if (!target) return null;
    return readerFor({
      provider: target.repository.provider,
      externalId: target.repository.externalId,
      url: target.repository.url,
      integrationId: target.integrationId,
      configuration: target.configuration,
    });
  };
}

/** How far before the oldest candidate the provider's list starts: commit times are the author's clock. */
const SINCE_MARGIN_MS = 86_400_000;
/** Commits listed from the tag at most (OQ-145). */
export const RELEASE_COMMIT_LIMIT = 1000;

export async function processRelease(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: GitReleasePayloadV1,
  readerFor: ReleaseReaderFor | undefined,
): Promise<Outcome> {
  const scope = gitScope(event);
  if (!scope) return { result: "skipped", reason: "no_repository" };
  const release = await upsertRelease(tx, scope, {
    tag: payload.tag,
    name: payload.name,
    publishedAt: new Date(payload.published_at),
    targetCommitish: payload.target_commitish,
    url: payload.url,
  });

  const candidates = await unreleasedShas(tx, scope.repositoryId);
  const oldest = candidates[0];
  if (!oldest) return { result: "applied", reason: null };
  const reader = readerFor ? await readerFor(tx, event) : null;
  // Failed, not skipped: a replay once the worker can read the provider records the release's contents.
  if (!reader) return { result: "failed", reason: "no_release_reader" };

  const listed = await reader.listCommits(release.tag, {
    since: new Date(oldest.at.getTime() - SINCE_MARGIN_MS),
    limit: RELEASE_COMMIT_LIMIT,
  });
  const reachable = new Set(listed.map((c) => c.sha));
  await recordReleaseCommits(
    tx,
    release,
    candidates.filter((c) => reachable.has(c.sha)).map((c) => c.sha),
  );
  return { result: "applied", reason: null };
}
