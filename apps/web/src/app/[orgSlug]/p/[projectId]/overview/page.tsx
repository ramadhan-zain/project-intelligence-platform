import { Suspense } from "react";
import { ProjectOverview } from "@/components/projects/project-overview";

export default function OverviewPage() {
  return (
    <Suspense>
      <ProjectOverview />
    </Suspense>
  );
}
