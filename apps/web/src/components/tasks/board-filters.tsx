"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { type BoardFilters, hasFilters, label, PRIORITIES, STATUSES, TYPES } from "./shared";
import { useProjectChoices } from "./use-project-data";

/**
 * The board's filter bar (S-08): search, repository / source, status (list view only), assignee, milestone,
 * priority, label, type, "blocked only" and "Agent only"
 * (agent changes not yet accepted). Each control writes one query-string parameter.
 */
export function BoardFilterBar({
  projectId,
  filters,
  withStatus,
  set,
  clear,
}: {
  projectId: string;
  filters: BoardFilters;
  withStatus: boolean;
  set: (name: string, value: string | null) => void;
  clear: () => void;
}) {
  const { people, milestones, repositories } = useProjectChoices(projectId);
  return (
    <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="sr-only">Filters</legend>
      <Input
        aria-label="Search title or ID"
        placeholder="Search title or ID"
        className="w-56"
        defaultValue={filters.q}
        onChange={(e) => set("q", e.target.value || null)}
      />
      <NativeSelect
        aria-label="Repository"
        value={filters.source[0] ?? ""}
        onChange={(e) => set("source", e.target.value || null)}
      >
        <option value="">All sources</option>
        <option value="platform">Platform</option>
        {repositories.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </NativeSelect>
      {withStatus ? (
        <NativeSelect
          aria-label="Status"
          value={filters.status[0] ?? ""}
          onChange={(e) => set("status", e.target.value || null)}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <NativeSelect
        aria-label="Assignee"
        value={filters.assignee[0] ?? ""}
        onChange={(e) => set("assignee", e.target.value || null)}
      >
        <option value="">Anyone</option>
        <option value="me">Me</option>
        <option value="none">Unassigned</option>
        {people.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Milestone"
        value={filters.milestone[0] ?? ""}
        onChange={(e) => set("milestone", e.target.value || null)}
      >
        <option value="">All milestones</option>
        {milestones.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Priority"
        value={filters.priority[0] ?? ""}
        onChange={(e) => set("priority", e.target.value || null)}
      >
        <option value="">Any priority</option>
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Type"
        value={filters.type[0] ?? ""}
        onChange={(e) => set("type", e.target.value || null)}
      >
        <option value="">Any type</option>
        {TYPES.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </NativeSelect>
      <Input
        aria-label="Label"
        placeholder="Label"
        className="w-32"
        defaultValue={filters.label[0] ?? ""}
        onChange={(e) => set("label", e.target.value.trim() || null)}
      />
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          checked={filters.blocked}
          onChange={(e) => set("blocked", e.target.checked ? "true" : null)}
        />
        ⛔ Blocked only
      </label>
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          checked={filters.agent}
          onChange={(e) => set("agent", e.target.checked ? "true" : null)}
        />
        Agent only
      </label>
      {hasFilters(filters) ? (
        <Button variant="ghost" size="sm" onClick={clear}>
          Clear filters
        </Button>
      ) : null}
    </fieldset>
  );
}
