import { Suspense } from "react";
import { DeveloperView } from "@/components/developer/developer-view";

export default function DeveloperPage() {
  return (
    <Suspense>
      <DeveloperView />
    </Suspense>
  );
}
