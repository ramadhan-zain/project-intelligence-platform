// `make db-rotate-secrets`: re-encrypt every integration secret, documentation source token (T-097), task tracker
// token (T-124) and tracker webhook signing secret (T-128) under the current SECRETS_ENCRYPTION_KEY, as the owner role, which crosses organizations (T-027,
// OQ-046). Run after moving the old key to SECRETS_ENCRYPTION_PREVIOUS_KEYS; remove the old key once this reports 0
// left.

import { ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { rotateIntegrationSecrets } from "../src/credentials.js";
import { keyringFromEnv } from "../src/crypto.js";
import { rotateDocumentationSourceTokens } from "../src/documentation-sources.js";
import * as schema from "../src/schema/index.js";
import { documentationSources, integrationSecrets, taskTrackers } from "../src/schema/index.js";
import { rotateTaskTrackerTokens } from "../src/task-trackers.js";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
if (!ownerUrl) {
  console.error("DATABASE_MIGRATION_URL must be set (see .env.example)");
  process.exit(1);
}
const keyring = keyringFromEnv();
const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
try {
  const db = drizzle(sql, { schema });
  const rotated =
    (await rotateIntegrationSecrets(db, keyring)) +
    (await rotateDocumentationSourceTokens(db, keyring)) +
    (await rotateTaskTrackerTokens(db, keyring));
  const left =
    (await db.$count(integrationSecrets, ne(integrationSecrets.keyId, keyring.currentKeyId))) +
    (await db.$count(documentationSources, ne(documentationSources.tokenKeyId, keyring.currentKeyId))) +
    (await db.$count(taskTrackers, ne(taskTrackers.tokenKeyId, keyring.currentKeyId))) +
    (await db.$count(taskTrackers, ne(taskTrackers.webhookSecretKeyId, keyring.currentKeyId)));
  console.log(
    `re-encrypted ${rotated} secret(s) with key ${keyring.currentKeyId}; ${left} left on other keys`,
  );
  if (left > 0) process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
