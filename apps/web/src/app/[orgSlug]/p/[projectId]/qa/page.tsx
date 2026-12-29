import { Suspense } from "react";
import { QaView } from "@/components/qa/qa-view";

export default function QaPage() {
  return (
    <Suspense>
      <QaView />
    </Suspense>
  );
}
