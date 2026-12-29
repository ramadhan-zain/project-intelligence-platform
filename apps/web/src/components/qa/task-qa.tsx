"use client";

import { listTaskRequirementsRoute, type TaskDetail } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { taskKey } from "@/components/tasks/shared";
import { useProject } from "@/components/tasks/use-project-data";
import { api } from "@/lib/api";
import { QaResults } from "./qa-results";
import { RecordResult } from "./record-result";

/**
 * The task's QA results, and for a bug the failed result it was filed from (OQ-164): the task end of the
 * requirement → task → QA trace.
 */
export function TaskQa({ task, projectId, base }: { task: TaskDetail; projectId: string; base: string }) {
  const { can } = useProject(projectId);
  const linked = useQuery({
    queryKey: [...taskKey(projectId, task.id), "requirements"],
    queryFn: () => api.call(listTaskRequirementsRoute, { params: { taskId: task.id } }),
  });
  const requirements = (linked.data?.items ?? []).map((r) => ({ id: r.id, code: r.code, title: r.title }));
  return (
    <>
      {task.type === "bug" ? (
        <QaResults
          projectId={projectId}
          base={base}
          title="Found by"
          label="QA result this bug was filed from"
          filter={{ bug_task_id: task.id }}
          empty="Not filed from a QA result."
        />
      ) : null}
      <QaResults
        projectId={projectId}
        base={base}
        title="QA results"
        filter={{ task_id: task.id }}
        empty="Not tested yet."
        aside={
          can("qa_result.write") ? (
            <RecordResult projectId={projectId} target={{ task, requirements }} trigger="+ Record result" />
          ) : null
        }
      />
    </>
  );
}
