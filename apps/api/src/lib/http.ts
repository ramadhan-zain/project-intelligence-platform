// Request helpers shared by the resource routes (rest-api-contract.md §Lists, §Versioning).
import type { FastifyRequest } from "fastify";
import { HttpError } from "../errors.js";

/** The version in `If-Match` (`3` or `"3"`); missing or malformed → `400 validation_failed`. */
export function ifMatchVersion(req: FastifyRequest): number {
  const raw = req.headers["if-match"];
  const match = typeof raw === "string" ? /^\s*"?(\d{1,9})"?\s*$/.exec(raw) : null;
  if (!match?.[1]) {
    throw new HttpError("validation_failed", "Send If-Match with the version you are changing", {
      issues: [{ field: "headers.if-match", message: "Required: the resource's current version" }],
    });
  }
  return Number(match[1]);
}

/** The opaque list cursor is the offset of the next page. */
export const encodeCursor = (offset: number) => Buffer.from(String(offset)).toString("base64url");

export function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = Number(Buffer.from(cursor, "base64url").toString());
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new HttpError("validation_failed", "Invalid query", {
      issues: [{ field: "query.cursor", message: "Pass back next_cursor unchanged" }],
    });
  }
  return offset;
}

/** `next_cursor` for a page of `count` items read at `offset` out of `total`. */
export function nextCursor(offset: number, count: number, total: number): string | null {
  const next = offset + count;
  return count > 0 && next < total ? encodeCursor(next) : null;
}
