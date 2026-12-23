"use client";

import { createProjectRoute } from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { orgProjectsKey } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";

/** S-05 *New project* (owners and admins, OQ-007): name, description, visibility, dates; opens its settings. */
export function CreateProject({ orgId, orgSlug }: { orgId: string; orgSlug: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"organization" | "members">("organization");
  const [start, setStart] = useState("");
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const project = await api.call(createProjectRoute, {
        body: {
          organization_id: orgId,
          name,
          description: description.trim() || null,
          visibility,
          start_date: start || null,
          target_date: target || null,
        },
      });
      await queryClient.invalidateQueries({ queryKey: orgProjectsKey(orgId) });
      setOpen(false);
      router.push(`/${orgSlug}/p/${project.id}/settings`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">New project</Button>
      </DialogTrigger>
      <DialogContent title="New project">
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <div className="grid gap-1.5">
            <label htmlFor="new-project-name" className="text-sm font-medium">
              Name
            </label>
            <Input id="new-project-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="new-project-description" className="text-sm font-medium">
              Description
            </label>
            <Input
              id="new-project-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="new-project-visibility" className="text-sm font-medium">
              Visibility
            </label>
            <NativeSelect
              id="new-project-visibility"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as "organization" | "members")}
            >
              <option value="organization">Whole organization</option>
              <option value="members">Project members only</option>
            </NativeSelect>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label htmlFor="new-project-start" className="text-sm font-medium">
                Start date
              </label>
              <Input
                id="new-project-start"
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="new-project-target" className="text-sm font-medium">
                Target date
              </label>
              <Input
                id="new-project-target"
                type="date"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
