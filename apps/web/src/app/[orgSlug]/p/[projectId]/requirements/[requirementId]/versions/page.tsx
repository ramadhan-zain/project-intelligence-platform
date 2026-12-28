import { Suspense } from "react";
import { RequirementVersions } from "@/components/requirements/requirement-versions";

export default function RequirementVersionsPage() {
  return (
    <Suspense>
      <RequirementVersions />
    </Suspense>
  );
}
