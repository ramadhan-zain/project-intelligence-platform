import { Suspense } from "react";
import { GanttView } from "@/components/gantt/gantt-view";

export default function GanttPage() {
  return (
    <Suspense>
      <GanttView />
    </Suspense>
  );
}
