import { Suspense } from "react";
import { DesignView } from "@/components/design/design-view";

export default function DesignPage() {
  return (
    <Suspense>
      <DesignView />
    </Suspense>
  );
}
