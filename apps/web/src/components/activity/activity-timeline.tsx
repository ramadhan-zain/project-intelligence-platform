"use client";

import {
  ACTIVITY_SOURCE_TYPES,
  type ActivityEntry,
  getProjectRoute,
  type ListResponse,
  listActivityRoute,
  listRepositoriesRoute,
  type ProjectDetail,
  type Repository,
} from "@pip/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { PROJECT_CHANGE_EVENT, projectKey } from "@/lib/sse";

/** Entity types the timeline filters by (the envelope's `entity.type`). */
const ENTITY_TYPES = [
  "task",
  "document",
  "requirement",
  "decision",
  "pull_request",
  "commit",
  "branch",
  "release",
  "qa_result",
  "approval",
  "note",
];
const dayFormat = new Intl.DateTimeFormat("en", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" });

/** `YYYY-MM-DD` of a date input → the start or end of that day in UTC, as the API's inclusive bounds. */
const dayBound = (day: string | null, end: boolean) =>
  day ? `${day}T${end ? "23:59:59.999" : "00:00:00.000"}Z` : undefined;

/**
 * S-11 activity timeline (FR-1.8, R-25): newest first, grouped by day, 50 at a time with "Load older"; filters in
 * the query string. A change on the project's stream shows "n new events · Show" instead of moving the list.
 */
export function ActivityTimeline() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const filters = {
    repository: search.get("repository"),
    entity: search.get("entity_type"),
    source: search.get("source_type"),
    from: search.get("from"),
    to: search.get("to"),
  };
  const [fresh, setFresh] = useState(0);

  const project = useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
  });
  const canDiagnose = project.data?.permissions.includes("project.manage") ?? false;
  const repositories = useQuery<ListResponse<Repository>>({
    queryKey: [...projectKey(projectId), "repositories"],
    queryFn: () => api.call(listRepositoriesRoute, { params: { projectId }, query: { limit: 100 } }),
  });

  // Not under the project's key: the stream must not move a list the user is reading.
  const events = useInfiniteQuery({
    queryKey: ["activity", projectId, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listActivityRoute, {
        params: { projectId },
        query: {
          cursor: pageParam,
          limit: 50,
          repository_id: filters.repository ? [filters.repository] : undefined,
          entity_type: filters.entity ? [filters.entity] : undefined,
          source_type: filters.source ? [filters.source as ActivityEntry["source"]["type"]] : undefined,
          from: dayBound(filters.from, false),
          to: dayBound(filters.to, true),
        },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  useEffect(() => {
    const onChange = (e: Event) => {
      if ((e as CustomEvent<{ projectId: string }>).detail.projectId === projectId) setFresh((n) => n + 1);
    };
    window.addEventListener(PROJECT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(PROJECT_CHANGE_EVENT, onChange);
  }, [projectId]);

  function setFilter(name: string, value: string) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    setFresh(0);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }

  async function showNew() {
    setFresh(0);
    window.scrollTo({ top: 0 });
    await events.refetch();
  }

  const days = useMemo(() => {
    const groups = new Map<string, ActivityEntry[]>();
    for (const page of events.data?.pages ?? []) {
      for (const entry of page.items) {
        const day = dayFormat.format(new Date(entry.occurred_at));
        groups.set(day, [...(groups.get(day) ?? []), entry]);
      }
    }
    return [...groups];
  }, [events.data]);

  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Activity</h1>
      <fieldset className="flex flex-wrap items-end gap-2">
        <legend className="sr-only">Filters</legend>
        <NativeSelect
          aria-label="Repository"
          value={filters.repository ?? ""}
          onChange={(e) => setFilter("repository", e.target.value)}
        >
          <option value="">All repositories</option>
          {repositories.data?.items.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Entity type"
          value={filters.entity ?? ""}
          onChange={(e) => setFilter("entity_type", e.target.value)}
        >
          <option value="">All entities</option>
          {ENTITY_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace("_", " ")}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Source type"
          value={filters.source ?? ""}
          onChange={(e) => setFilter("source_type", e.target.value)}
        >
          <option value="">All sources</option>
          {ACTIVITY_SOURCE_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace("_", " ")}
            </option>
          ))}
        </NativeSelect>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="activity-from">
          From
          <Input
            id="activity-from"
            type="date"
            className="w-40"
            value={filters.from ?? ""}
            onChange={(e) => setFilter("from", e.target.value)}
          />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="activity-to">
          To
          <Input
            id="activity-to"
            type="date"
            className="w-40"
            value={filters.to ?? ""}
            onChange={(e) => setFilter("to", e.target.value)}
          />
        </label>
      </fieldset>

      {fresh > 0 ? (
        <Alert className="flex items-center justify-between">
          <span>
            {fresh} new event{fresh === 1 ? "" : "s"}
          </span>
          <Button size="sm" variant="outline" onClick={showNew}>
            Show
          </Button>
        </Alert>
      ) : null}

      {events.isPending ? <Skeleton className="h-40" /> : null}
      {events.isError ? <Alert variant="destructive">The activity could not be loaded.</Alert> : null}
      {events.data && days.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events match.</p>
      ) : null}

      {days.map(([day, entries]) => (
        <div key={day} className="grid gap-1">
          <h2 className="text-sm font-medium text-muted-foreground">{day}</h2>
          <ol className="divide-y rounded-md border bg-card" aria-label={`Events of ${day}`}>
            {entries.map((e) => (
              <EventRow key={e.id} entry={e} canDiagnose={canDiagnose} />
            ))}
          </ol>
        </div>
      ))}

      {events.hasNextPage ? (
        <Button
          variant="outline"
          className="justify-self-center"
          disabled={events.isFetchingNextPage}
          onClick={() => events.fetchNextPage()}
        >
          {events.isFetchingNextPage ? "Loading…" : "Load older"}
        </Button>
      ) : null}
    </section>
  );
}

function EventRow({ entry, canDiagnose }: { entry: ActivityEntry; canDiagnose: boolean }) {
  const reference = entry.entity.title ?? entry.entity.external_id;
  return (
    <li className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[4rem_1fr_auto] sm:items-baseline sm:gap-3">
      <time dateTime={entry.occurred_at} className="font-mono text-xs text-muted-foreground">
        {timeFormat.format(new Date(entry.occurred_at))}
      </time>
      <div className="grid min-w-0 gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{entry.event_type}</span>
          <span className="text-muted-foreground">{entry.entity.type.replace("_", " ")}</span>
          <span className="truncate">{reference}</span>
        </div>
        {entry.summary ? <p className="text-muted-foreground">{entry.summary}</p> : null}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge className="border-current">
            {entry.source.type.replace("_", " ")} · {entry.source.name}
          </Badge>
          {entry.repository ? <span>⎇ {entry.repository.name}</span> : null}
          <span>
            by {entry.actor.name} ({entry.actor.type})
          </span>
          {entry.sync_result ? (
            <span title={entry.sync_result.reason ?? undefined}>sync: {entry.sync_result.result}</span>
          ) : null}
        </div>
      </div>
      {canDiagnose ? (
        <Button
          variant="ghost"
          size="sm"
          className="text-xs"
          onClick={() => navigator.clipboard?.writeText(entry.id)}
          title={entry.id}
        >
          Copy event id
        </Button>
      ) : null}
    </li>
  );
}
