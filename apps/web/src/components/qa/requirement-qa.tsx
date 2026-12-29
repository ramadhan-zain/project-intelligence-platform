"use client";

import type { RequirementDetail } from "@pip/contracts";
import { useProject } from "@/components/tasks/use-project-data";
import { QaResults } from "./qa-results";
import { RecordResult } from "./record-result";

/** The requirement's QA results (OQ-164): the requirement end of the requirement → task → QA trace. */
export function RequirementQa({
  projectId,
  requirement: r,
  base,
}: {
  projectId: string;
  requirement: RequirementDetail;
  base: string;
}) {
  const { can } = useProject(projectId);
  return (
    <QaResults
      projectId={projectId}
      base={base}
      title="QA results"
      filter={{ requirement_id: r.id }}
      empty="Not tested yet."
      aside={
        can("qa_result.write") ? (
          <RecordResult
            projectId={projectId}
            target={{ requirement: { id: r.id, code: r.code, title: r.title } }}
            trigger="+ Record result"
          />
        ) : null
      }
    />
  );
}
