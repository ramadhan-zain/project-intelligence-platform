# Notion as a documentation source

**Version:** 1.0 (2026-12-30, T-097) · FR-11.7, FR-11.1 · decisions OQ-151, OQ-175

A project can read documentation from Notion: the pages it names (with their child pages) and every page of the
databases it names become documents of the project, in Markdown, with their Notion page as source. They are owned
by Notion: edit them there; a page edited in Notion becomes the next version of its document within 15 minutes.

## Adding a source (project managers)

1. In Notion, *Settings* → *Connections* → *Develop or manage integrations* → *New integration* (internal, read
   content only). Copy its token.
2. Share the pages and databases with the integration (page menu → *Connections* → the integration).
3. Add the source through the API, `POST /api/projects/<project id>/documentation-sources`:
   `{ "provider": "notion", "name": "Handbook", "token": "<token>", "pages": ["<page id>"],
   "databases": ["<database id>"], "categories": { "<parent page id>": "architecture" } }`. The token is stored
   encrypted and never shown again; the operator must have set `SECRETS_ENCRYPTION_KEY`.

## Categories

A page of a database with a `Category` select takes its value; any other page takes the category the source names
for its parent page or database; else it is `custom` with `general` kept. A value that is not a platform category
(`Runbook`) is `custom` with the value kept (FR-3.12).

## What is read

Headings, paragraphs, lists, to-dos, quotes, callouts, toggles, code and dividers, with bold, italic, strikethrough,
inline code and links; nested blocks to three levels. Images, tables, embeds and databases inside a page are left
out. Archived pages are skipped. A removed source is no longer read; its documents stay as they were.
