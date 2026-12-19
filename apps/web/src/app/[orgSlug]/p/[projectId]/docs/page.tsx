import { Suspense } from "react";
import { DocumentList } from "@/components/documents/document-list";

export default function DocumentsPage() {
  return (
    <Suspense>
      <DocumentList />
    </Suspense>
  );
}
