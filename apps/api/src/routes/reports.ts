// Reports across projects (T-094, FR-12.5, AC-25; S-15, R-28). Projects as the management view sees them
// (OQ-194, OQ-190): owners and admins every project of the organization, other members the projects they are a
// member of, archived left out. Within each project only reports the caller may read as documents, through the
// same evaluator as the document page (`reachOf`), so the list never names a report its page would refuse.
import { listReportsRoute, REPORT_PROJECT_CAP } from "@pip/contracts";
import { type Database, listProjects, listReports, withTenant } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { decodeCursor, nextCursor } from "../lib/http.js";
import { projectGrants, requireMember } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { reachOf } from "./documents.js";

export interface ReportDeps {
  db: Database;
}

export function registerReportRoutes(app: FastifyInstance, { db }: ReportDeps): void {
  registerRoute(app, listReportsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const orgId = params.orgId;
    const standing = await requireMember(db, principal, orgId);
    const seesAll = standing.role === "owner" || standing.role === "admin";
    const offset = decodeCursor(query.cursor);

    return withTenant(db, { orgId, userId: principal.userId }, async (tx) => {
      const listed = await listProjects(tx, {
        seesAll,
        // OQ-194, as OQ-190: a member who is not an owner or admin sees the projects they are a member of.
        mine: !seesAll,
        sort: { field: "name", direction: "asc" },
        limit: REPORT_PROJECT_CAP + 1,
      });
      const truncated = listed.items.length > REPORT_PROJECT_CAP;
      const scopes = listed.items.slice(0, REPORT_PROJECT_CAP).map((project) => ({
        project,
        reach: reachOf({ orgId, project, ...projectGrants(standing.actor, project) }),
      }));
      // A project where the caller reads no document is not one of theirs for this list.
      const visible = scopes.filter((s) => s.reach.visibilities.length > 0);
      const wanted = query.project ? new Set(query.project) : null;
      const { items, total } = await listReports(
        tx,
        visible
          .filter((s) => !wanted || wanted.has(s.project.id))
          .map((s) => ({
            projectId: s.project.id,
            projectName: s.project.name,
            visibilities: s.reach.visibilities,
          })),
        { types: query.type, from: query.from, to: query.to, offset, limit: query.limit },
      );
      return {
        items: items.map((r) => ({
          id: r.id,
          title: r.title,
          report_type: r.reportType,
          period_start: r.periodStart,
          period_end: r.periodEnd,
          time_zone: r.timeZone,
          project: r.project,
          updated_at: r.updatedAt.toISOString(),
        })),
        next_cursor: nextCursor(offset, items.length, total),
        total,
        projects: visible.map((s) => ({ id: s.project.id, name: s.project.name })),
        truncated,
      };
    });
  });
}
