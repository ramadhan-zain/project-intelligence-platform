import { Suspense } from "react";
import { NotificationsPage } from "@/components/notifications/notifications";

export default function Page() {
  return (
    <Suspense>
      <NotificationsPage />
    </Suspense>
  );
}
