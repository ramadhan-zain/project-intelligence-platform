"use client";

import { listDesignReferencesRoute } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Panel } from "@/components/tasks/panel";
import { useProject } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { Progress } from "./design-view";
import { NewDesignReference } from "./new-design-reference";
import { reviewLabel } from "./shared";

/** The design references of one requirement, with their author and review state (AC-21). */
export function RequirementDesigns({
  projectId,
  requirementId,
  base,
}: {
  projectId: string;
  requirementId: string;
  base: string;
}) {
  const router = useRouter();
  const { can } = useProject(projectId);
  const designs = useQuery({
    queryKey: [...projectKey(projectId), "design-references", { requirementId }],
    queryFn: () =>
      api.call(listDesignReferencesRoute, {
        params: { projectId },
        query: { requirement_id: requirementId, limit: 100 },
      }),
  });

  return (
    <Panel
      title="Design references"
      aside={
        can("design_reference.write") ? (
          <NewDesignReference
            projectId={projectId}
            requirementId={requirementId}
            trigger="+ Add design"
            onCreated={(r) => router.push(`${base}/design/${r.id}`)}
          />
        ) : null
      }
    >
      {designs.isPending ? <Skeleton className="h-10" /> : null}
      {designs.isError ? <Alert variant="destructive">Design references could not be loaded.</Alert> : null}
      {designs.data && designs.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No design references yet.</p>
      ) : null}
      {designs.data && designs.data.items.length > 0 ? (
        <ul className="grid gap-1">
          {designs.data.items.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 text-sm">
              <Link href={`${base}/design/${d.id}`} className="hover:underline">
                {d.title}
              </Link>
              <Badge className="bg-card">{reviewLabel(d.approval_status)}</Badge>
              <span className="text-xs text-muted-foreground">by {d.created_by?.name ?? "unknown"}</span>
              <span className="text-xs text-muted-foreground">
                <Progress progress={d.progress} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
