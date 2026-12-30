// The Notion API calls the documentation adapter needs (T-097, OQ-175): a page, its blocks (with their children)
// and a database's pages, with a source's integration token. No Notion SDK: a few requests over `fetch`.
/** A Notion page object (`GET /v1/pages/:id`, or an item of a database query). */
export type NotionPage = Record<string, unknown>;
/** A Notion block object with, when it has any, its children read already. */
export type NotionBlock = Record<string, unknown> & { children?: NotionBlock[] };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const NOTION_API_URL = "https://api.notion.com/v1";
export const NOTION_VERSION = "2022-06-28";
/** Deepest nesting of block children read. */
const MAX_DEPTH = 3;
/** Most pages of one listing read (10 000 items). */
const MAX_PAGES = 100;

export class NotionApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`Notion ${path}: HTTP ${status}`);
    this.name = "NotionApiError";
  }
}

export interface NotionClientOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

export interface NotionClient {
  page(id: string): Promise<NotionPage>;
  /** The page's blocks, children of blocks that have them read too (to a depth of 3). */
  blocks(id: string): Promise<NotionBlock[]>;
  /** Every page of a database. */
  databasePages(id: string): Promise<NotionPage[]>;
}

type Json = Record<string, unknown>;

export function notionClient(options: NotionClientOptions): NotionClient {
  const fetchImpl = options.fetch ?? fetch;
  const base = (options.apiUrl ?? NOTION_API_URL).replace(/\/$/, "");
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetchImpl(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "notion-version": NOTION_VERSION,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new NotionApiError(res.status, path);
    return (await res.json()) as T;
  }
  async function children(id: string, depth: number): Promise<NotionBlock[]> {
    const out: NotionBlock[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = `page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res: Json = await call<Json>(`/blocks/${encodeURIComponent(id)}/children?${query}`);
      for (const block of (res.results as NotionBlock[]) ?? []) {
        // A child page is read as a page of its own, not inlined.
        if (block.has_children && block.type !== "child_page" && depth < MAX_DEPTH) {
          block.children = await children(String(block.id), depth + 1);
        }
        out.push(block);
      }
      if (!res.has_more || typeof res.next_cursor !== "string") break;
      cursor = res.next_cursor;
    }
    return out;
  }
  return {
    page: (id) => call<NotionPage>(`/pages/${encodeURIComponent(id)}`),
    blocks: (id) => children(id, 0),
    async databasePages(id) {
      const out: NotionPage[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res: Json = await call<Json>(`/databases/${encodeURIComponent(id)}/query`, {
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
        });
        out.push(...((res.results as NotionPage[]) ?? []));
        if (!res.has_more || typeof res.next_cursor !== "string") break;
        cursor = res.next_cursor;
      }
      return out;
    },
  };
}
