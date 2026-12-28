import { Suspense } from "react";
import { TaskBoard } from "@/components/tasks/task-board";

export default function BoardPage() {
  return (
    <Suspense>
      <TaskBoard />
    </Suspense>
  );
}
