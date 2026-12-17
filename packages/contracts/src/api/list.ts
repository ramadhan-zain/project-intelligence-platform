import { z } from "zod";

export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;

/** `?cursor=&limit=` on every list route. The cursor is opaque: pass back `next_cursor` unchanged. */
export const ListQuery = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT),
});
export type ListQuery = z.infer<typeof ListQuery>;

/** List response `{ items, next_cursor, total? }`; `total` only where a screen shows a count. */
export function listOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    next_cursor: z.string().nullable(),
    total: z.number().int().nonnegative().optional(),
  });
}
export type ListResponse<T> = { items: T[]; next_cursor: string | null; total?: number };

/** A filter given as repeated query parameters (`?status=todo&status=blocked`); always parsed to an array. */
export function repeated<T extends z.ZodType<string>>(value: T) {
  return z.union([value, z.array(value)]).transform((v): z.output<T>[] => (Array.isArray(v) ? v : [v]));
}

/** `?sort=field` (ascending) or `?sort=-field` (descending), limited to the given fields. */
export function sortBy<const F extends readonly [string, ...string[]]>(fields: F) {
  type Sort = F[number] | `-${F[number]}`;
  const values = fields.flatMap((f) => [f, `-${f}`]) as [string, ...string[]];
  return z.enum(values) as unknown as z.ZodType<Sort, Sort>;
}

/** Splits a validated sort value into field and direction. */
export function parseSort<F extends string>(sort: F | `-${F}`): { field: F; direction: "asc" | "desc" } {
  return sort.startsWith("-")
    ? { field: sort.slice(1) as F, direction: "desc" }
    : { field: sort as F, direction: "asc" };
}
