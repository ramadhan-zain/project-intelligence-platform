// One-shot migration entry of the API image (T-111): the stack's `migrate` service runs `node dist/migrate.js`
// before the apps start. Creates or updates the app role and applies pending migrations as the owner (T-020);
// forward-only (OQ-036). The owner URL is given to this service only.
import { runMigrations } from "@pip/db";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl) {
  console.error("DATABASE_MIGRATION_URL and DATABASE_URL must be set");
  process.exit(1);
}
await runMigrations({ ownerUrl, appUrl });
console.log(JSON.stringify({ msg: "migrations applied" }));
