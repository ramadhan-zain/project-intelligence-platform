// Built-in Notion documentation adapter, `getDocuments()` + `normalize()` (T-097; FR-11.7, FR-11.1, FR-3.12;
// adapter-contract.md, OQ-151, OQ-175): a Notion page and its blocks become one Markdown document with a category
// and its page URL as source reference. Pure: reading pages is `client.ts`'s. The category is the page's `Category`
// select (a page of a database), else the source's category for the page's parent, else `custom` with
// `original_type: general`; an unknown category is `custom` with the original kept (FR-3.12).
import { type DocumentCategory, normalizeDocumentCategory } from "@pip/contracts";

import type { NotionBlock, NotionPage } from "./client.js";

export {
  NotionApiError,
  type NotionBlock,
  type NotionClient,
  type NotionClientOptions,
  type NotionPage,
  notionClient,
} from "./client.js";

export const NOTION_SOURCE_TYPE = "notion";
/** The category of a page nothing names one for (OQ-151 "general"; not a platform category). */
export const NOTION_DEFAULT_CATEGORY = "general";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

export interface NotionDocument {
  externalId: string;
  title: string;
  type: DocumentCategory;
  format: "markdown";
  content: string;
  sourceReference: string;
  sourceUrl: string;
  sourceUpdatedAt: Date;
  metadata: Record<string, unknown>;
}

/** The page id without dashes, as Notion URLs carry it. */
export const notionId = (id: string) => id.replace(/-/g, "").toLowerCase();

/** The id of the page's parent page or database, or null in the workspace. */
export function parentOf(page: NotionPage): string | null {
  const parent = obj(page.parent);
  return str(parent.page_id) ?? str(parent.database_id) ?? null;
}

export function pageTitle(page: NotionPage): string {
  for (const property of Object.values(obj(page.properties))) {
    const p = obj(property);
    if (p.type === "title") return plain(p.title).trim() || "Untitled";
  }
  return "Untitled";
}

function plain(richText: unknown): string {
  return Array.isArray(richText) ? richText.map((t) => str(obj(t).plain_text) ?? "").join("") : "";
}

/** Rich text as Markdown: bold, italic, strikethrough, inline code and links. */
function markdown(richText: unknown): string {
  if (!Array.isArray(richText)) return "";
  return richText
    .map((t) => {
      const part = obj(t);
      let text = str(part.plain_text) ?? "";
      if (!text) return "";
      const a = obj(part.annotations);
      if (a.code) text = `\`${text}\``;
      if (a.bold) text = `**${text}**`;
      if (a.italic) text = `*${text}*`;
      if (a.strikethrough) text = `~~${text}~~`;
      const href = str(part.href);
      return href ? `[${text}](${href})` : text;
    })
    .join("");
}

/** Blocks as Markdown lines; nested children of list items are indented. Unknown blocks are left out. */
export function blocksToMarkdown(blocks: NotionBlock[], depth = 0): string {
  const indent = "  ".repeat(depth);
  const out: string[] = [];
  let number = 0;
  for (const block of blocks) {
    const type = str(block.type) ?? "";
    const body = obj(block[type]);
    const text = markdown(body.rich_text);
    number = type === "numbered_list_item" ? number + 1 : 0;
    const nested = block.children?.length ? blocksToMarkdown(block.children, depth + 1) : "";
    switch (type) {
      case "heading_1":
      case "heading_2":
      case "heading_3":
        out.push(`${"#".repeat(Number(type.slice(-1)))} ${text}`, "");
        break;
      case "paragraph":
        out.push(`${indent}${text}`, "");
        break;
      case "bulleted_list_item":
        out.push(`${indent}- ${text}`);
        if (nested) out.push(nested.trimEnd());
        continue;
      case "numbered_list_item":
        out.push(`${indent}${number}. ${text}`);
        if (nested) out.push(nested.trimEnd());
        continue;
      case "to_do":
        out.push(`${indent}- [${body.checked ? "x" : " "}] ${text}`);
        if (nested) out.push(nested.trimEnd());
        continue;
      case "quote":
      case "callout":
        out.push(`${indent}> ${text}`, "");
        break;
      case "toggle":
        out.push(`${indent}${text}`, "");
        if (nested) out.push(nested.trimEnd(), "");
        continue;
      case "code":
        out.push(
          `${indent}\`\`\`${str(body.language) ?? ""}`,
          ...plain(body.rich_text)
            .split("\n")
            .map((l) => indent + l),
          `${indent}\`\`\``,
          "",
        );
        break;
      case "divider":
        out.push("---", "");
        break;
      case "child_page":
        // A child page is a document of its own; this one names it.
        out.push(`${indent}*Page: ${str(body.title) ?? "Untitled"}*`, "");
        break;
      default:
        break;
    }
    if (nested && type !== "toggle") out.push(nested.trimEnd(), "");
  }
  // A list ends with a blank line before what follows.
  return `${out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

/** The category of a page (OQ-151). */
export function categoryOf(
  page: NotionPage,
  categories: Readonly<Record<string, string>> = {},
): { type: DocumentCategory; original?: string } {
  const property = Object.entries(obj(page.properties)).find(
    ([name]) => name.toLowerCase() === "category",
  )?.[1];
  const selected = str(obj(obj(property).select).name);
  const parent = parentOf(page);
  const mapped = parent
    ? (categories[parent] ??
      categories[notionId(parent)] ??
      Object.entries(categories).find(([k]) => notionId(k) === notionId(parent))?.[1])
    : undefined;
  const value = selected ?? mapped ?? NOTION_DEFAULT_CATEGORY;
  const normalized = normalizeDocumentCategory(value);
  return normalized.metadata
    ? { type: normalized.type, original: normalized.metadata.original_type }
    : { type: normalized.type };
}

/** One page and its blocks as a document (FR-11.7). */
export function pageToDocument(
  page: NotionPage,
  blocks: NotionBlock[],
  categories?: Readonly<Record<string, string>>,
): NotionDocument {
  const id = notionId(String(page.id));
  const category = categoryOf(page, categories);
  const parent = parentOf(page);
  return {
    externalId: `notion:${id}`,
    title: pageTitle(page).slice(0, 500),
    type: category.type,
    format: "markdown",
    content: blocksToMarkdown(blocks),
    sourceReference: id,
    sourceUrl: str(page.url) ?? `https://www.notion.so/${id}`,
    sourceUpdatedAt: new Date(String(page.last_edited_time)),
    metadata: {
      source_type: NOTION_SOURCE_TYPE,
      ...(parent ? { notion_parent_id: notionId(parent) } : {}),
      ...(category.original ? { original_type: category.original } : {}),
    },
  };
}
