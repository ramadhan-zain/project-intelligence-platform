import type { Document } from "@pip/contracts";
import { Badge } from "@/components/ui/badge";

/**
 * Provenance markers of screens.md §2 (BR-002, BR-012, BR-013), text and icon, never colour alone: the source
 * badge for a synchronized document, `Agent`, `Generated · <generator>`, and the private lock.
 */
export function DocumentMarkers({ doc }: { doc: Document }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs">
      {doc.origin === "repository" || doc.origin === "external_service" ? (
        <Badge
          className="border-[color:var(--prov-source)] text-[color:var(--prov-source)]"
          title={doc.source_path ?? undefined}
        >
          ⎇ {doc.repository?.name ?? doc.origin.replace("_", " ")}
        </Badge>
      ) : null}
      {doc.origin === "agent" ? (
        <Badge className="border-[color:var(--prov-agent)] bg-[color:var(--prov-agent)] text-white">
          Agent
        </Badge>
      ) : null}
      {doc.origin === "generated" ? (
        <Badge className="border-dashed border-[color:var(--prov-generated)] text-[color:var(--prov-generated)]">
          Generated · {doc.generator ?? "unknown"}
        </Badge>
      ) : null}
      {doc.origin === "platform" ? <span className="text-muted-foreground">Platform</span> : null}
      {doc.origin === "upload" ? <span className="text-muted-foreground">Upload</span> : null}
      {doc.visibility === "private" ? <span className="text-muted-foreground">🔒 private</span> : null}
    </span>
  );
}
