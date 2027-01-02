import { Suspense } from "react";
import { ManagementView } from "@/components/management/management-view";

export default function ManagementPage() {
  return (
    <Suspense>
      <ManagementView />
    </Suspense>
  );
}
