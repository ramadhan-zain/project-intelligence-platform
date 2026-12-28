import { Suspense } from "react";
import { TaskDetailView } from "@/components/tasks/task-detail";

export default function TaskPage() {
  return (
    <Suspense>
      <TaskDetailView />
    </Suspense>
  );
}
