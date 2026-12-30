// Notifications job (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172). Every minute, for each organization in its
// own system tenant context, the records written since the organization's cursor become in-app notifications for
// the users who should hear of them. Ordinary sync paths stay as they are: the job only reads what they stored, and
// makes no LLM call. A failing organization is logged and left for the next pass, which reads its window again.
import { type Database, deriveNotifications, maintenanceOrganizationIds, withTenant } from "@pip/db";
import type { Log } from "../runtime/index.js";

/** Every minute (OQ-172). */
export const NOTIFICATIONS_SCHEDULE = { pattern: "* * * * *", tz: "UTC" } as const;
export const NOTIFICATIONS_JOB = "notifications";

export interface NotificationsReport {
  organizations: number;
  made: number;
  failed: string[];
}

const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/** One pass over every organization (or `organizationIds`), up to `now`. Throws when one failed, to be retried. */
export async function runNotifications(
  db: Database,
  options: { now?: Date; log?: Log; organizationIds?: string[] } = {},
): Promise<NotificationsReport> {
  const { now = new Date(), log = jsonLog } = options;
  const report: NotificationsReport = { organizations: 0, made: 0, failed: [] };
  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    report.organizations += 1;
    try {
      const made = await withTenant(db, { orgId, userId: null }, (tx) => deriveNotifications(tx, now));
      report.made += made;
      if (made > 0) log({ msg: "notifications made", organization_id: orgId, count: made });
    } catch (err) {
      report.failed.push(orgId);
      log({ msg: "notifications failed", organization_id: orgId, error: (err as Error).message });
    }
  }
  if (report.failed.length > 0) {
    throw new Error(`notifications failed for ${report.failed.length} organization(s)`);
  }
  return report;
}
