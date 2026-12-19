"use client";

import {
  type ListResponse,
  listMembersRoute,
  type OrganizationMember,
  removeMemberRoute,
  updateMemberRoute,
} from "@pip/contracts";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { orgKey } from "./use-org";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const PAGE = 50;

/** S-04 members: search, role and status filters, 50 a page; change role, suspend / reactivate, remove. */
export function Members({
  orgId,
  myUserId,
  iAmOwner,
}: {
  orgId: string;
  myUserId: string;
  iAmOwner: boolean;
}) {
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  /** Cursors of the pages seen so far: `next_cursor` is opaque, so going back reuses one the API gave. */
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const page = cursors.length - 1;
  const setPage = (next: number) =>
    setCursors((seen) => (next <= 0 ? [undefined] : next < seen.length ? seen.slice(0, next + 1) : seen));
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<OrganizationMember | null>(null);

  const key = [...orgKey(orgId), "members", { q, role, status, cursor: cursors[page] }];
  const members = useQuery<ListResponse<OrganizationMember>>({
    queryKey: key,
    queryFn: () =>
      api.call(listMembersRoute, {
        params: { orgId },
        query: {
          q: q.trim() || undefined,
          role: role ? [role as OrganizationMember["role"]] : undefined,
          status: status ? [status as OrganizationMember["status"]] : undefined,
          limit: PAGE,
          cursor: cursors[page],
        },
      }),
    placeholderData: keepPreviousData,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: [...orgKey(orgId), "members"] });

  async function change(
    member: OrganizationMember,
    body: { role?: OrganizationMember["role"]; status?: "active" | "suspended" },
  ) {
    setError(null);
    try {
      await api.call(updateMemberRoute, { params: { orgId, memberId: member.id }, body });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove(member: OrganizationMember) {
    setError(null);
    try {
      await api.call(removeMemberRoute, { params: { orgId, memberId: member.id } });
      setRemoving(null);
      await refresh();
    } catch (err) {
      setRemoving(null);
      setError(errorMessage(err));
    }
  }

  const total = members.data?.total ?? 0;
  return (
    <section className="grid gap-3" aria-label="Members">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search name or e-mail"
          placeholder="Search name or e-mail"
          className="w-64"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
        />
        <NativeSelect
          aria-label="Role"
          value={role}
          onChange={(e) => {
            setRole(e.target.value);
            setPage(0);
          }}
        >
          <option value="">Role: all</option>
          <option value="owner">owner</option>
          <option value="admin">admin</option>
          <option value="member">member</option>
        </NativeSelect>
        <NativeSelect
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(0);
          }}
        >
          <option value="">Status: all</option>
          <option value="active">active</option>
          <option value="suspended">suspended</option>
        </NativeSelect>
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Table>
        <thead>
          <tr>
            <Th>Name</Th>
            <Th>E-mail</Th>
            <Th>Role</Th>
            <Th>Status</Th>
            <Th>Joined</Th>
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {members.data?.items.map((m) => (
            <tr key={m.id}>
              <Td>
                {m.user.name}
                {m.user.id === myUserId ? <span className="text-muted-foreground"> (you)</span> : null}
              </Td>
              <Td className="font-mono text-xs">{m.user.email}</Td>
              <Td>
                <NativeSelect
                  aria-label={`Role of ${m.user.name}`}
                  value={m.role}
                  disabled={m.is_last_owner}
                  title={m.is_last_owner ? "The last owner cannot be demoted" : undefined}
                  onChange={(e) => change(m, { role: e.target.value as OrganizationMember["role"] })}
                >
                  {iAmOwner || m.role === "owner" ? <option value="owner">owner</option> : null}
                  <option value="admin">admin</option>
                  <option value="member">member</option>
                </NativeSelect>
              </Td>
              <Td>{m.status}</Td>
              <Td>{dateFormat.format(new Date(m.joined_at))}</Td>
              <Td className="text-right whitespace-nowrap">
                {m.is_last_owner ? (
                  <span className="text-xs text-muted-foreground">last owner</span>
                ) : (
                  <>
                    {m.status === "suspended" ? (
                      <Button variant="ghost" size="sm" onClick={() => change(m, { status: "active" })}>
                        Reactivate
                      </Button>
                    ) : (
                      <Button variant="ghost" size="sm" onClick={() => change(m, { status: "suspended" })}>
                        Suspend
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      onClick={() => setRemoving(m)}
                    >
                      Remove
                    </Button>
                  </>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total} member{total === 1 ? "" : "s"}
        </span>
        <span className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!members.data?.next_cursor}
            onClick={() => setCursors((seen) => [...seen, members.data?.next_cursor ?? undefined])}
          >
            Next
          </Button>
        </span>
      </div>
      <Dialog open={removing !== null} onOpenChange={(open) => (open ? null : setRemoving(null))}>
        {removing ? (
          <DialogContent
            title={`Remove ${removing.user.name}?`}
            description="Removes access to every project of the organization; their history stays."
          >
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button variant="destructive" onClick={() => remove(removing)}>
                Remove member
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}
