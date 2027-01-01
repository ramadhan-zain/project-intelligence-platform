// Milestones, schedule, progress and risks (T-117, T-088, FR-5.13, FR-6.2, FR-6.7, AC-13; R-19 – R-21). Reading needs
// `task.read` on the project; milestones change with `project.manage` (OQ-107). Progress comes with its rule and
// inputs (FR-6.7); the Gantt start rule is `scheduleBar` (OQ-035) and the tiles `progressTiles` (OQ-107).
import {
  createMilestoneRoute,
  getProgressRoute,
  getRisksRoute,
  getScheduleRoute,
  listMilestonesRoute,
  type Milestone as MilestoneBody,
  type ProjectProgress,
  updateMilestoneRoute,
} from "@pip/contracts";
import {
  createMilestone,
  type Database,
  getMilestoneView,
  listBlockedTasks,
  listDependencyEdges,
  listMilestones,
  listProgressTasks,
  listRiskInputs,
  listSchedule,
  type MilestoneView,
  notifyProjectChange,
  organizationTimeZone,
  type TenantTransaction,
  updateMilestone,
  VersionConflictError,
  weeklyDoneTrend,
  withTenant,
} from "@pip/db";
import { computeProgress, progressTiles, scheduleBar, type TaskPriority, type TaskStatus } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { progressConfig, RULE_NAMES } from "../services/progress.js";
import { projectRisks, projectRiskThresholds, riskTimeZone } from "../services/risks.js";

export interface PlanningDeps {
  db: Database;
}

const MANAGE_REFUSAL = "Only owners, admins and the project's managers manage milestones";
const FINISHED_MILESTONE = new Set(["completed", "cancelled"]);

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const milestoneNotFound = () => new HttpError("not_found", "Milestone not found");

/** Today in UTC, `YYYY-MM-DD`. */
const today = () => new Date().toISOString().slice(0, 10);

const isLate = (m: { targetDate: string | null; status: string }) =>
  m.targetDate !== null && m.targetDate < today() && !FINISHED_MILESTONE.has(m.status);

function toMilestoneBody(v: MilestoneView): MilestoneBody {
  const m = v.milestone;
  return {
    id: m.id,
    project_id: m.projectId,
    name: m.name,
    description: m.description,
    target_date: m.targetDate,
    status: m.status as MilestoneBody["status"],
    position: m.position,
    task_counts: { done: v.done, total: v.total },
    is_late: isLate(m),
    version: m.version,
  };
}

function notifyMilestone(
  tx: TenantTransaction,
  m: { id: string; projectId: string },
  change: "created" | "updated",
) {
  return notifyProjectChange(tx, {
    type: "milestone.changed",
    entity_type: "milestone",
    entity_id: m.id,
    project_id: m.projectId,
    change,
    occurred_at: new Date().toISOString(),
  });
}

/** `?x=none|<id>` → ids and the "none" flag. */
function splitNone(values: readonly string[] | undefined, none: string) {
  if (!values) return { ids: undefined, none: false };
  return { ids: values.filter((v) => v !== none), none: values.includes(none) };
}

export function registerPlanningRoutes(app: FastifyInstance, { db }: PlanningDeps): void {
  registerRoute(app, listMilestonesRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "task.read");
    const rows = await withTenant(db, tenant(principal, orgId), (tx) =>
      listMilestones(tx, params.projectId, query.status),
    );
    return { items: rows.map(toMilestoneBody) };
  });

  registerRoute(app, createMilestoneRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const view = await withTenant(db, tenant(principal, orgId), async (tx) => {
      const created = await createMilestone(tx, {
        organizationId: orgId,
        projectId: params.projectId,
        name: body.name,
        description: body.description ?? null,
        targetDate: body.target_date ?? null,
        status: body.status,
        position: body.position,
      });
      await notifyMilestone(tx, created, "created");
      return getMilestoneView(tx, params.projectId, created.id);
    });
    reply.code(201);
    return toMilestoneBody(view as MilestoneView);
  });

  registerRoute(app, updateMilestoneRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const version = ifMatchVersion(req);
    try {
      return await withTenant(db, tenant(principal, orgId), async (tx) => {
        const updated = await updateMilestone(
          tx,
          params.projectId,
          params.milestoneId,
          {
            name: body.name,
            description: body.description,
            targetDate: body.target_date,
            status: body.status,
            position: body.position,
          },
          version,
        );
        if (!updated) throw milestoneNotFound();
        if (updated.version !== version) await notifyMilestone(tx, updated, "updated");
        return toMilestoneBody(
          (await getMilestoneView(tx, params.projectId, params.milestoneId)) as MilestoneView,
        );
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = err.current as MilestoneView | null;
        throw new HttpError("version_conflict", "The milestone changed since you read it", {
          current: current ? toMilestoneBody(current) : null,
        });
      }
      throw err;
    }
  });

  registerRoute(app, getScheduleRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "task.read");
    const offset = decodeCursor(query.cursor);
    const milestone = splitNone(query.milestone_id, "none");
    const assignee = splitNone(
      query.assignee?.map((a) => (a === "me" ? principal.userId : a)),
      "none",
    );
    const repository = splitNone(query.repository, "platform");
    const { items, total, edges } = await withTenant(db, tenant(principal, orgId), async (tx) => {
      const page = await listSchedule(tx, params.projectId, {
        milestoneIds: milestone.ids,
        noMilestone: milestone.none,
        assigneeIds: assignee.ids,
        unassigned: assignee.none,
        repositoryIds: repository.ids,
        platform: repository.none,
        statuses: query.status,
        q: query.q,
        priorities: query.priority,
        types: query.type,
        labels: query.label,
        blocked: query.blocked === "true",
        agent: query.agent === "true",
        offset,
        limit: query.limit,
      });
      const edges = await listDependencyEdges(
        tx,
        page.items.map((t) => t.id),
      );
      return { ...page, edges };
    });
    return {
      items: items.map((t) => {
        const bar = scheduleBar({
          startDate: t.startDate,
          dueDate: t.dueDate,
          firstInProgressAt: t.firstInProgressAt,
        });
        return {
          id: t.id,
          title: t.title,
          external_id: t.externalId,
          status: t.status as TaskStatus,
          assignee: t.assignee,
          milestone_id: t.milestoneId,
          start_date: t.startDate,
          due_date: t.dueDate,
          start: bar.start,
          due: bar.due,
          start_derivation: bar.startDerivation,
          is_blocked: t.isBlocked,
          version: t.version,
          source: {
            type: t.adapterType ?? "platform",
            // A repository is shown by the part of `owner/name` after `/` (OQ-076).
            repository: t.repository && {
              id: t.repository.id,
              name: t.repository.externalId.slice(t.repository.externalId.lastIndexOf("/") + 1),
            },
            url: t.sourceUrl,
          },
        };
      }),
      next_cursor: nextCursor(offset, items.length, total),
      total,
      dependencies: edges.map((e) => ({
        blocking_task_id: e.blockingTaskId,
        blocked_task_id: e.blockedTaskId,
      })),
    };
  });

  registerRoute(app, getProgressRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId, project } = await requireProject(db, principal, params.projectId, "task.read");
    const milestoneId = query.milestone_id;
    const config = progressConfig(project.settings);
    const data = await withTenant(db, tenant(principal, orgId), async (tx) => {
      if (milestoneId && !(await getMilestoneView(tx, params.projectId, milestoneId)))
        throw milestoneNotFound();
      const [tasks, milestones, blocked, trend] = await Promise.all([
        listProgressTasks(tx, params.projectId, milestoneId),
        listMilestones(tx, params.projectId),
        listBlockedTasks(tx, params.projectId, { milestoneId, limit: 20 }),
        weeklyDoneTrend(tx, params.projectId, { milestoneId }),
      ]);
      return { tasks, milestones, blocked, trend };
    });

    const result = computeProgress(
      data.tasks.map((t) => ({
        status: t.status as TaskStatus,
        priority: t.priority as TaskPriority | null,
      })),
      config,
    );
    const body: ProjectProgress = {
      rule: {
        id: config.rule,
        name: RULE_NAMES[config.rule],
        formula: result.formula,
        options: result.inputs.weights ? { weights: { ...result.inputs.weights } } : {},
      },
      value: result.value,
      inputs: {
        done: result.inputs.done,
        total: result.inputs.total,
        cancelled_excluded: result.inputs.cancelled,
        counted: result.inputs.counted,
        ...(result.inputs.weights
          ? {
              weights: { ...result.inputs.weights },
              counted_weight: result.inputs.counted_weight,
              done_weight: result.inputs.done_weight,
            }
          : {}),
      },
      tiles: progressTiles(
        data.tasks.map((t) => ({ status: t.status as TaskStatus, hasOpenBlocker: t.hasOpenBlocker })),
      ),
      milestones: data.milestones
        .filter((v) => !milestoneId || v.milestone.id === milestoneId)
        .map((v) => ({
          id: v.milestone.id,
          name: v.milestone.name,
          target_date: v.milestone.targetDate,
          status: v.milestone.status as MilestoneBody["status"],
          done: v.done,
          total: v.total,
          is_late: isLate(v.milestone),
        })),
      blocked: data.blocked.items.map((b) => ({
        id: b.id,
        title: b.title,
        status: b.status as TaskStatus,
        assignee: b.assignee,
        blocked_by: b.blockedBy,
        since: b.since.toISOString(),
      })),
      blocked_total: data.blocked.total,
      trend: data.trend,
    };
    if (query.explain === "1") {
      body.counted_task_ids = data.tasks.filter((t) => t.status !== "cancelled").map((t) => t.id);
    }
    return body;
  });

  registerRoute(app, getRisksRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId, project } = await requireProject(db, principal, params.projectId, "task.read");
    const { rows, timeZone } = await withTenant(db, tenant(principal, orgId), async (tx) => {
      const [rows, timeZone] = await Promise.all([
        listRiskInputs(tx, params.projectId),
        organizationTimeZone(tx, orgId),
      ]);
      return { rows, timeZone };
    });
    return projectRisks(rows, {
      now: new Date(),
      timeZone: riskTimeZone(timeZone),
      thresholds: projectRiskThresholds(project.settings),
    });
  });
}
