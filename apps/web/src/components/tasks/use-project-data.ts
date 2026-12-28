"use client";

import {
  getProjectRoute,
  listMilestonesRoute,
  listProjectMembersRoute,
  listRepositoriesRoute,
  type ProjectDetail,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { projectKey } from "@/lib/sse";

/** The project and the caller's permissions on it (R-06): drive which actions the board and detail show. */
export function useProject(projectId: string) {
  const project = useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
  });
  const can = (permission: string) => project.data?.permissions.includes(permission) ?? false;
  return { project, can };
}

/**
 * Assignee choices (project members, and the signed-in user, who may read the project through an organization
 * role without being a project member; OQ-093), milestones and repositories (source choices) of the project.
 */
export function useProjectChoices(projectId: string) {
  const session = useSession();
  const members = useQuery({
    queryKey: [...projectKey(projectId), "members"],
    queryFn: () => api.call(listProjectMembersRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const milestones = useQuery({
    queryKey: [...projectKey(projectId), "milestones"],
    queryFn: () => api.call(listMilestonesRoute, { params: { projectId } }),
  });
  const repositories = useQuery({
    queryKey: [...projectKey(projectId), "repositories"],
    queryFn: () => api.call(listRepositoriesRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const people = (members.data?.items ?? []).map((m) => ({ id: m.user.id, name: m.user.name }));
  const me = session.data?.user;
  if (me && !people.some((p) => p.id === me.id)) people.unshift({ id: me.id, name: me.name });
  return {
    people,
    milestones: milestones.data?.items ?? [],
    repositories: repositories.data?.items ?? [],
  };
}
