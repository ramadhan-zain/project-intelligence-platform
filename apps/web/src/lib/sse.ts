"use client";

// One EventSource per open project (S-01, FR-9.13): every change message refreshes the queries of that project,
// so visible lists update without a reload. The stream carries identifiers only (OQ-081); data is refetched.
import { CHANGE_TYPES } from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

export type LiveState = "connecting" | "live" | "reconnecting";

/** Fired on `window` for every change of the open project, for screens that count instead of refetching. */
export const PROJECT_CHANGE_EVENT = "pip:project-change";

/** Query keys of a project start with this, so one invalidation refreshes them all. */
export const projectKey = (projectId: string) => ["project", projectId] as const;

export function useProjectChanges(projectId: string | null | undefined): LiveState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<LiveState>("connecting");

  useEffect(() => {
    if (!projectId) return;
    setState("connecting");
    // The browser reconnects by itself after an error, with `Last-Event-ID`.
    const source = new EventSource(`/api/events/stream?project_id=${encodeURIComponent(projectId)}`, {
      withCredentials: true,
    });
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      window.dispatchEvent(new CustomEvent(PROJECT_CHANGE_EVENT, { detail: { projectId } }));
    };
    source.onopen = () => setState("live");
    source.onerror = () => setState("reconnecting");
    for (const type of CHANGE_TYPES) source.addEventListener(type, refresh);
    return () => {
      for (const type of CHANGE_TYPES) source.removeEventListener(type, refresh);
      source.close();
    };
  }, [projectId, queryClient]);

  return state;
}
