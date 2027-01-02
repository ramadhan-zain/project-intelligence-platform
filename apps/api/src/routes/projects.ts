// Projects and project members (T-032, FR-1.3, FR-1.4, FR-1.5, R-05–R-07, OQ-070–OQ-074). Every route asks the
// permission evaluator: reading needs `project.read`, changing `project.manage`, creating `project.create`.
// Changes are audited in the data layer.
import {
  addProjectMemberRoute,
  createProjectRoute,
  getProjectRoute,
  listProjectMembersRoute,
  listProjectsRoute,
  type Project as ProjectBody,
  type ProjectDetail as ProjectDetailBody,
  type ProjectMember as ProjectMemberBody,
  parseSort,
  removeProjectMemberRoute,
  updateProjectMemberRoute,
  updateProjectRoute,
} from "@pip/contracts";
import {
  AlreadyProjectMemberError,
  addProjectMember,
  createProject,
  type Database,
  listProjectMembers,
  listProjects,
  NotOrganizationMemberError,
  type Project,
  ProjectDatesError,
  type ProjectMember,
  removeProjectMember,
  updateProject,
  updateProjectMember,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { type Action, type Actor, can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { projectGrants, requireMember, requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { projectProgress } from "../services/progress.js";
import { storedRiskThresholds, withRiskThresholds } from "../services/risks.js";

export interface ProjectDeps {
  db: Database;
}

/** Project actions a screen may offer, reported in `permissions` (R-06). Document and approval rights need a
 * document or an approval target and are asked where those are shown. */
const PROJECT_PERMISSIONS = [
  "project.manage",
  "project.read",
  "task.read",
  "activity.read",
  "task.write",
  "document.write",
  "comment.write",
  "requirement.read",
  "requirement.create",
  "change_request.create",
  "qa_result.write",
  "design_reference.write",
] as const satisfies readonly Action[];

function toProjectBody(project: Project): ProjectBody {
  return {
    id: project.id,
    organization_id: project.organizationId,
    name: project.name,
    description: project.description,
    status: project.status,
    visibility: project.visibility,
    project_manager: project.projectManager,
    start_date: project.startDate,
    target_date: project.targetDate,
    my_role: project.myRole,
    repository_count: project.repositoryCount,
    task_counts: project.taskCounts,
    progress: projectProgress(project),
    last_activity_at: project.lastActivityAt.toISOString(),
    created_at: project.createdAt.toISOString(),
    version: project.version,
  };
}

function toProjectDetailBody(project: Project, actor: Actor): ProjectDetailBody {
  const grants = projectGrants(actor, project);
  const permissions = PROJECT_PERMISSIONS.filter((a) => can(grants.actor, a, grants.resource));
  const settings = project.settings as ProjectDetailBody["settings"];
  const thresholds = storedRiskThresholds(project.settings);
  return {
    ...toProjectBody(project),
    permissions,
    settings: {
      ...(settings.progress_rule ? { progress_rule: settings.progress_rule } : {}),
      ...(Object.keys(thresholds).length > 0 ? { risk_thresholds: thresholds } : {}),
    },
  };
}

function toProjectMemberBody(member: ProjectMember): ProjectMemberBody {
  return {
    id: member.id,
    user: member.user,
    role: member.role,
    permissions: member.permissions,
    added_at: member.addedAt.toISOString(),
  };
}

const projectMemberNotFound = () => new HttpError("not_found", "Project member not found");

function toProjectHttpError(err: unknown): unknown {
  if (err instanceof NotOrganizationMemberError) {
    return new HttpError("validation_failed", "Invalid body", {
      issues: [{ field: `body.${err.field}`, message: "Not an active member of the organization" }],
    });
  }
  if (err instanceof ProjectDatesError) {
    return new HttpError("validation_failed", "Invalid body", {
      issues: [{ field: "body.target_date", message: "target_date is before start_date" }],
    });
  }
  if (err instanceof AlreadyProjectMemberError) {
    return new HttpError("already_member", "This user is a member of the project already");
  }
  return err;
}

export function registerProjectRoutes(app: FastifyInstance, { db }: ProjectDeps): void {
  const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });

  registerRoute(app, listProjectsRoute, async ({ query, req }) => {
    const principal = req.principal as Principal;
    const orgId = query.organization_id;
    const standing = await requireMember(db, principal, orgId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, orgId), (tx) =>
      listProjects(tx, {
        seesAll: standing.role === "owner" || standing.role === "admin",
        q: query.q,
        statuses: query.status,
        mine: query.mine === "true",
        sort: parseSort(query.sort),
        offset,
        limit: query.limit,
      }),
    );
    // The query reads only what the caller may see; the evaluator has the last word on each project.
    const readable = items.filter((p) => {
      const grants = projectGrants(standing.actor, p);
      return can(grants.actor, "project.read", grants.resource);
    });
    return {
      items: readable.map(toProjectBody),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createProjectRoute, async ({ body, req, reply }) => {
    const principal = req.principal as Principal;
    const orgId = body.organization_id;
    const standing = await requireMember(db, principal, orgId);
    if (!can(standing.actor, "project.create", { organizationId: orgId })) {
      throw new HttpError("forbidden", "Only owners and admins create projects");
    }
    try {
      const project = await withTenant(db, tenant(principal, orgId), (tx) =>
        createProject(tx, {
          name: body.name,
          description: body.description,
          status: body.status,
          visibility: body.visibility,
          projectManagerId: body.project_manager_id,
          startDate: body.start_date,
          targetDate: body.target_date,
        }),
      );
      reply.code(201);
      return toProjectDetailBody(project, standing.actor);
    } catch (err) {
      throw toProjectHttpError(err);
    }
  });

  registerRoute(app, getProjectRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { project, actor } = await requireProject(db, principal, params.projectId);
    return toProjectDetailBody(project, actor);
  });

  registerRoute(app, updateProjectRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const {
      orgId,
      actor,
      project: current,
    } = await requireProject(db, principal, params.projectId, "project.manage");
    const version = ifMatchVersion(req);
    let settings: Record<string, unknown> | undefined;
    if (body.settings?.progress_rule !== undefined) {
      const { progress_rule: _old, ...rest } = current.settings;
      settings = body.settings.progress_rule ? { ...rest, progress_rule: body.settings.progress_rule } : rest;
    }
    if (body.settings?.risk_thresholds !== undefined) {
      settings = withRiskThresholds(settings ?? current.settings, body.settings.risk_thresholds);
    }
    try {
      const project = await withTenant(db, tenant(principal, orgId), (tx) =>
        updateProject(tx, params.projectId, version, {
          settings,
          name: body.name,
          description: body.description,
          status: body.status,
          visibility: body.visibility,
          projectManagerId: body.project_manager_id,
          startDate: body.start_date,
          targetDate: body.target_date,
        }),
      );
      if (!project) throw new HttpError("not_found", "Project not found");
      return toProjectDetailBody(project, actor);
    } catch (err) {
      if (err instanceof VersionConflictError) {
        throw new HttpError("version_conflict", "The project changed since you read it", {
          current: toProjectBody(err.current as Project),
        });
      }
      throw toProjectHttpError(err);
    }
  });

  registerRoute(app, listProjectMembersRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, orgId), (tx) =>
      listProjectMembers(tx, params.projectId, {
        q: query.q,
        roles: query.role,
        offset,
        limit: query.limit,
      }),
    );
    return { items: items.map(toProjectMemberBody), next_cursor: nextCursor(offset, items.length, total) };
  });

  registerRoute(app, addProjectMemberRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage");
    try {
      const member = await withTenant(db, tenant(principal, orgId), (tx) =>
        addProjectMember(tx, params.projectId, { userId: body.user_id, role: body.role }),
      );
      reply.code(201);
      return toProjectMemberBody(member);
    } catch (err) {
      throw toProjectHttpError(err);
    }
  });

  registerRoute(app, updateProjectMemberRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage");
    const member = await withTenant(db, tenant(principal, orgId), (tx) =>
      updateProjectMember(tx, params.projectId, params.memberId, body.role),
    );
    if (!member) throw projectMemberNotFound();
    return toProjectMemberBody(member);
  });

  registerRoute(app, removeProjectMemberRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage");
    const removed = await withTenant(db, tenant(principal, orgId), (tx) =>
      removeProjectMember(tx, params.projectId, params.memberId),
    );
    if (!removed) throw projectMemberNotFound();
    reply.code(204);
    return null;
  });
}
