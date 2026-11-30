// Column and constraint helpers shared by the schema files; not exported from the package.
import { type SQL, sql } from "drizzle-orm";
import { pgPolicy, timestamp } from "drizzle-orm/pg-core";

/** `<column> in ('a', 'b')` for a check constraint. */
export function oneOf(column: string, values: readonly string[]): SQL {
  return sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(", ")})`);
}

export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Standard tenant policy (migrations/0000_tenant_context.sql): the row belongs to the current organization. */
export const tenantIsolation = (column = "organization_id") =>
  pgPolicy("tenant_isolation", {
    for: "all",
    using: sql.raw(`${column} = app.current_org_id()`),
    withCheck: sql.raw(`${column} = app.current_org_id()`),
  });
