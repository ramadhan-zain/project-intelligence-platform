"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dialog as DialogPrimitive } from "radix-ui";
import { TaskDetailView } from "./task-detail";

/** The query-string parameter that opens a task as a side sheet over the board or the Gantt (S-08, S-13). */
export const SHEET_PARAM = "task";

/** Href of the current screen with `taskId` open in the sheet; filters, view and sort stay. */
export function useSheetHref(): (taskId: string) => string {
  const pathname = usePathname();
  const search = useSearchParams();
  return (taskId) => {
    const next = new URLSearchParams(search.toString());
    next.set(SHEET_PARAM, taskId);
    return `${pathname}?${next}`;
  };
}

/**
 * S-09 as a side sheet (560 px, screens.md §3) over the screen that opened it: `?task=<id>` in the query string, so
 * the browser's Back closes it and a link to it can be shared. *Expand* opens the full page (T-123).
 */
export function TaskSheet() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const taskId = search.get(SHEET_PARAM);

  function close() {
    const next = new URLSearchParams(search.toString());
    next.delete(SHEET_PARAM);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }

  return (
    <DialogPrimitive.Root open={taskId !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20" />
        <DialogPrimitive.Content
          aria-label="Task"
          className="fixed inset-y-0 right-0 z-50 w-full max-w-[560px] overflow-y-auto border-l bg-card p-6 shadow-lg"
        >
          <DialogPrimitive.Title className="sr-only">Task</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            The task over the board; Expand opens the full page.
          </DialogPrimitive.Description>
          {taskId ? <TaskDetailView key={taskId} taskId={taskId} onClose={close} /> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
