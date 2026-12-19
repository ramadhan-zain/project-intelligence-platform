import { Suspense } from "react";
import { ActivityTimeline } from "@/components/activity/activity-timeline";

export default function ActivityPage() {
  return (
    <Suspense>
      <ActivityTimeline />
    </Suspense>
  );
}
