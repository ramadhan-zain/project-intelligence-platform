"use client";

import { getOrganizationRoute, type Organization, updateOrganizationRoute } from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { SESSION_KEY } from "@/lib/session";
import { orgKey } from "./use-org";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

/** Reports run in UTC when the organization names no time zone (OQ-180). */
const DEFAULT_TIME_ZONE = "UTC";

/** The browser's IANA names, with `UTC` (which `supportedValuesOf` leaves out) first (OQ-183). */
const TIME_ZONES = [
  DEFAULT_TIME_ZONE,
  ...Intl.supportedValuesOf("timeZone").filter((tz) => tz !== DEFAULT_TIME_ZONE),
];

function storedTimeZone(org: Organization): string {
  const tz = org.settings.time_zone;
  return typeof tz === "string" && tz ? tz : DEFAULT_TIME_ZONE;
}

/**
 * S-04 General: name, slug and report time zone (`If-Match`). A new slug changes every URL, so the page moves
 * with it.
 */
export function GeneralSettings({ orgId }: { orgId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const org = useQuery<Organization>({
    queryKey: [...orgKey(orgId), "detail"],
    queryFn: () => api.call(getOrganizationRoute, { params: { orgId } }),
  });
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [timeZone, setTimeZone] = useState(DEFAULT_TIME_ZONE);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (org.data) {
      setName(org.data.name);
      setSlug(org.data.slug);
      setTimeZone(storedTimeZone(org.data));
    }
  }, [org.data]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!org.data) return;
    setMessage(null);
    try {
      const body = {
        ...(name !== org.data.name ? { name } : {}),
        ...(slug !== org.data.slug ? { slug } : {}),
        ...(timeZone !== storedTimeZone(org.data) ? { settings: { time_zone: timeZone } } : {}),
      };
      if (Object.keys(body).length === 0) return;
      const saved = await api.call(
        updateOrganizationRoute,
        { params: { orgId }, body },
        { ifMatch: org.data.version },
      );
      queryClient.setQueryData([...orgKey(orgId), "detail"], saved);
      await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
      setMessage({ ok: true, text: "Saved." });
      if (saved.slug !== org.data.slug) router.replace(`/${saved.slug}/settings`);
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">General</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid max-w-md gap-3">
          {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
          <div className="grid gap-1.5">
            <label htmlFor="org-name" className="text-sm font-medium">
              Name
            </label>
            <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="org-slug" className="text-sm font-medium">
              Slug
            </label>
            <Input
              id="org-slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="font-mono"
              required
            />
            <span className="text-xs text-muted-foreground">Changes every URL; old links stop working.</span>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="org-time-zone" className="text-sm font-medium">
              Time zone
            </label>
            <NativeSelect
              id="org-time-zone"
              value={timeZone}
              onChange={(e) => setTimeZone(e.target.value)}
              aria-describedby="org-time-zone-hint"
            >
              {(TIME_ZONES.includes(timeZone) ? TIME_ZONES : [timeZone, ...TIME_ZONES]).map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </NativeSelect>
            <span id="org-time-zone-hint" className="text-xs text-muted-foreground">
              Daily and weekly reports are made at 08:00 in this time zone.
            </span>
          </div>
          {org.data ? (
            <p className="text-sm text-muted-foreground">
              Created {dateFormat.format(new Date(org.data.created_at))}
            </p>
          ) : null}
          <Button type="submit" className="justify-self-start" disabled={!org.data}>
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
