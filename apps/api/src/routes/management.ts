// Management view (T-088, FR-6.6, AC-25; S-14, R-27). Owners and admins see every project of the organization;
// other members the projects they are a member of (OQ-190); archived projects are left out. Each project's health
// comes from its delivery-risk flags (OQ-192); scope changes and reports follow OQ-193; resource allocation is
// the open-task count per assignee per project (D-011).
import {
  getManagementRoute,
  MANAGEMENT_LATE_MILESTONE_CAP,
  MANAGEMENT_PROJECT_CAP,
  type ManagementOverview,
  type ManagementProject,
  parseSort,
  RISK_FLAG_KINDS,
} from "@pip/contracts";
import {
  type Database,
  listProjects,
  listRiskInputs,
  managementProjectCounts,
  openTasksByAssignee,
  organizationTimeZone,
  withTenant,
} from "@pip/db";
import { can, PROJECT_HEALTHS, projectHealth } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { projectGrants, requireMember } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { projectProgress } from "../services/progress.js";
import { localDate, projectRisks, projectRiskThresholds, riskTimeZone } from "../services/risks.js";

export interface ManagementDeps {
  db: Database;
}

/** Change requests decided this many days back count as recent (OQ-193). */
export const RECENT_DECISION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Rank by badness, `PROJECT_HEALTHS` order: off track highest, so `health` sorts worst first. */
const HEALTH_RANK = Object.fromEntries(PROJECT_HEALTHS.map((h, i) => [h, i + 1]));

export function registerManagementRoutes(app: FastifyInstance, { db }: ManagementDeps): void {
  registerRoute(app, getManagementRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const orgId = params.orgId;
    const standing = await requireMember(db, principal, orgId);
    const seesAll = standing.role === "owner" || standing.role === "admin";
    const now = new Date();

    const data = await withTenant(db, { orgId, userId: principal.userId }, async (tx) => {
      const listed = await listProjects(tx, {
        seesAll,
        // OQ-190: a member who is not an owner or admin sees the projects they are a member of.
        mine: !seesAll || query.mine === "true",
        sort: { field: "name", direction: "asc" },
        limit: MANAGEMENT_PROJECT_CAP + 1,
      });
      // The query reads only what the caller may see; the evaluator has the last word on each project.
      const readable = listed.items.filter((p) => {
        const grants = projectGrants(standing.actor, p);
        return can(grants.actor, "task.read", grants.resource);
      });
      const truncated = readable.length > MANAGEMENT_PROJECT_CAP;
      const projects = readable.slice(0, MANAGEMENT_PROJECT_CAP);
      const ids = projects.map((p) => p.id);
      const risks = [];
      for (const p of projects) risks.push(await listRiskInputs(tx, p.id));
      const [timeZone, counts, allocation] = await Promise.all([
        organizationTimeZone(tx, orgId),
        managementProjectCounts(tx, ids, new Date(now.getTime() - RECENT_DECISION_DAYS * DAY_MS)),
        openTasksByAssignee(tx, ids),
      ]);
      return { projects, risks, timeZone, counts, allocation, truncated };
    });

    const timeZone = riskTimeZone(data.timeZone);
    const countsById = new Map(data.counts.map((c) => [c.projectId, c]));
    const today = localDate(now, timeZone);
    const lateMilestones: ManagementOverview["late_milestones"] = [];
    let rows: ManagementProject[] = data.projects.map((p, i) => {
      const inputs = data.risks[i] ?? { tasks: [], milestones: [], approvals: [] };
      const risk = projectRisks(inputs, { now, timeZone, thresholds: projectRiskThresholds(p.settings) });
      for (const f of risk.flags) {
        if (f.kind !== "milestone_overdue") continue;
        lateMilestones.push({
          project: { id: p.id, name: p.name },
          id: f.entity.id,
          name: f.entity.title,
          target_date: String(f.inputs.target_date),
          open_tasks: f.related.length,
        });
      }
      const client = inputs.approvals.filter((a) => a.approvalType === "client");
      const c = countsById.get(p.id);
      const riskCounts = Object.fromEntries(
        RISK_FLAG_KINDS.map((k) => [k, risk.rules.find((r) => r.kind === k)?.count ?? 0]),
      ) as ManagementProject["risk_counts"];
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        project_manager: p.projectManager,
        target_date: p.targetDate,
        progress: projectProgress(p),
        health: projectHealth(risk.flags),
        risk_counts: riskCounts,
        thresholds: risk.thresholds,
        late_milestones: riskCounts.milestone_overdue,
        client_approvals: {
          pending: client.length,
          // Rows come oldest first.
          oldest_requested_at: client[0]?.requestedAt.toISOString() ?? null,
        },
        change_requests: {
          waiting: c?.changeRequestsWaiting ?? 0,
          decided_recently: c?.changeRequestsDecided ?? 0,
        },
        reports: { daily: c?.dailyReport ?? null, weekly: c?.weeklyReport ?? null },
      };
    });

    if (query.health) rows = rows.filter((r) => r.health === query.health);
    const { field, direction } = parseSort(query.sort);
    const sign = direction === "asc" ? 1 : -1;
    const byName = (a: ManagementProject, b: ManagementProject) =>
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);
    rows.sort((a, b) => {
      if (field === "health") {
        return sign * ((HEALTH_RANK[b.health] ?? 0) - (HEALTH_RANK[a.health] ?? 0)) || byName(a, b);
      }
      if (field === "target_date") {
        // No target date last, either way.
        if (a.target_date === b.target_date) return byName(a, b);
        if (a.target_date === null) return 1;
        if (b.target_date === null) return -1;
        return sign * a.target_date.localeCompare(b.target_date);
      }
      return sign * byName(a, b);
    });

    const shown = new Set(rows.map((r) => r.id));
    const people = new Map<string, ManagementOverview["allocation"][number]>();
    for (const a of data.allocation) {
      if (!shown.has(a.projectId)) continue;
      let person = people.get(a.assignee.id);
      if (!person) {
        person = { assignee: a.assignee, counts: [], total: 0 };
        people.set(a.assignee.id, person);
      }
      person.counts.push({ project_id: a.projectId, open: a.open });
      person.total += a.open;
    }

    return {
      today,
      time_zone: timeZone,
      projects: rows,
      truncated: data.truncated,
      late_milestones: lateMilestones
        .filter((m) => shown.has(m.project.id))
        .sort((a, b) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name))
        .slice(0, MANAGEMENT_LATE_MILESTONE_CAP),
      // Rows come by name already.
      allocation: [...people.values()],
    };
  });
}
