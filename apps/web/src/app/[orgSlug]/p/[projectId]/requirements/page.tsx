import { Suspense } from "react";
import { RequirementList } from "@/components/requirements/requirement-list";

export default function RequirementsPage() {
  return (
    <Suspense>
      <RequirementList />
    </Suspense>
  );
}
