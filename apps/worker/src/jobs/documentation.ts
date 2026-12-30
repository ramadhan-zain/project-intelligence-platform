// Documentation job (T-097, FR-11.7, FR-11.1; OQ-151, OQ-175): every 15 minutes, for each organization in its own
// system tenant context, each external documentation source is read with its own token and its pages upserted as
// `external_service` documents; a page whose `last_edited_time` is the stored one is not read again, and a changed
// one writes the next version (FR-11.4). The provider is read outside the database transaction; what it yields is
// written in one. A source that fails is marked `error` and read again next time; no LLM call (NFR-3).
import {
  type Database,
  type DocumentationSource,
  type Keyring,
  knownExternalDocuments,
  maintenanceOrganizationIds,
  markDocumentationSourceRead,
  sourcesToRead,
  upsertExternalDocument,
  withTenant,
} from "@pip/db";
import type { FetchLike } from "../adapters/notion/client.js";
import {
  type NotionBlock,
  type NotionClient,
  type NotionDocument,
  type NotionPage,
  notionClient,
  notionId,
  pageToDocument,
} from "../adapters/notion/index.js";
import type { Log } from "../runtime/index.js";

export const DOCUMENTATION_SCHEDULE = { pattern: "*/15 * * * *", tz: "UTC" } as const;
export const DOCUMENTATION_JOB = "documentation";
/** Most pages one source yields per pass. */
const MAX_SOURCE_PAGES = 500;

export interface DocumentationReport {
  sources: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: string[];
}

export interface DocumentationOptions {
  keyring: Keyring;
  now?: Date;
  log?: Log;
  organizationIds?: string[];
  /** For tests: the Notion API double. */
  fetch?: FetchLike;
  notionApiUrl?: string;
}

const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/**
 * Every page of a source: its pages and their child pages, and every page of its databases, each with its blocks.
 * Child pages are only found among the blocks, so every page's blocks are read each pass; an unchanged page is
 * then not written.
 */
async function pagesOf(client: NotionClient, source: DocumentationSource) {
  const out: { page: NotionPage; blocks: NotionBlock[] }[] = [];
  const seen = new Set<string>();
  const queue: NotionPage[] = [];
  for (const id of source.configuration.databases ?? []) queue.push(...(await client.databasePages(id)));
  for (const id of source.configuration.pages ?? []) queue.push(await client.page(id));
  while (queue.length > 0 && out.length < MAX_SOURCE_PAGES) {
    const page = queue.shift() as NotionPage;
    const id = notionId(String(page.id));
    if (seen.has(id) || page.archived === true || page.in_trash === true) continue;
    seen.add(id);
    const blocks = await client.blocks(String(page.id));
    out.push({ page, blocks });
    for (const block of blocks) {
      if (block.type === "child_page") queue.push(await client.page(String(block.id)));
    }
  }
  return out;
}

async function readSource(
  db: Database,
  orgId: string,
  source: DocumentationSource,
  token: string,
  options: DocumentationOptions,
  report: DocumentationReport,
) {
  const client = notionClient({
    token,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.notionApiUrl ? { apiUrl: options.notionApiUrl } : {}),
  });
  const tenant = { orgId, userId: null };
  const known = await withTenant(db, tenant, (tx) => knownExternalDocuments(tx, source.projectId, source.id));
  const pages = await pagesOf(client, source);
  const changed: NotionDocument[] = [];
  for (const { page, blocks } of pages) {
    const external = `notion:${notionId(String(page.id))}`;
    const edited = new Date(String(page.last_edited_time));
    if (known.get(external)?.getTime() === edited.getTime()) {
      report.unchanged += 1;
      continue;
    }
    changed.push(pageToDocument(page, blocks, source.configuration.categories));
  }
  await withTenant(db, tenant, async (tx) => {
    for (const document of changed) {
      const result = await upsertExternalDocument(
        tx,
        { projectId: source.projectId, sourceId: source.id },
        document,
      );
      report[result] += 1;
    }
    await markDocumentationSourceRead(tx, source.id, { at: options.now ?? new Date() });
  });
}

/** One pass over every organization (or `organizationIds`). Throws when a source failed, to be retried. */
export async function runDocumentationSync(
  db: Database,
  options: DocumentationOptions,
): Promise<DocumentationReport> {
  const log = options.log ?? jsonLog;
  const report: DocumentationReport = { sources: 0, created: 0, updated: 0, unchanged: 0, failed: [] };
  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    const tenant = { orgId, userId: null };
    const sources = await withTenant(db, tenant, (tx) => sourcesToRead(tx, options.keyring));
    for (const { source, token } of sources) {
      report.sources += 1;
      try {
        await readSource(db, orgId, source, token.reveal(), options, report);
      } catch (err) {
        report.failed.push(source.id);
        const message = (err as Error).message;
        log({
          msg: "documentation source failed",
          organization_id: orgId,
          source_id: source.id,
          error: message,
        });
        await withTenant(db, tenant, (tx) => markDocumentationSourceRead(tx, source.id, { error: message }));
      }
    }
  }
  if (report.failed.length > 0) throw new Error(`documentation failed for ${report.failed.length} source(s)`);
  return report;
}
