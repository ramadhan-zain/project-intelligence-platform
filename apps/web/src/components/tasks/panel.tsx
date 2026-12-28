import type { ReactNode } from "react";

/** A titled section of the task detail. */
export function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-2" aria-label={title}>
      <div className="flex items-center justify-between">
        <h2 className="font-medium">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function LockNote({ reason }: { reason: string | undefined }) {
  return (
    <span className="text-xs text-muted-foreground" title={reason}>
      🔒 {reason ?? "read only"}
    </span>
  );
}
