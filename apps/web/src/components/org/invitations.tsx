"use client";

import {
  createInvitationRoute,
  type Invitation,
  type IssuedInvitation,
  listInvitationsRoute,
  resendInvitationRoute,
  revokeInvitationRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { orgKey } from "./use-org";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

/** E-mails typed one per line or comma-separated (S-04 invite dialog). */
export function parseEmails(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((e) => e.trim())
        .filter(Boolean),
    ),
  ];
}

/** S-04 pending (and expired) invitations with resend and revoke, and the invite dialog. */
export function Invitations({ orgId, iAmOwner }: { orgId: string; iAmOwner: boolean }) {
  const queryClient = useQueryClient();
  const key = [...orgKey(orgId), "invitations"];
  const invitations = useQuery<{ items: Invitation[] }>({
    queryKey: key,
    queryFn: () =>
      api.call(listInvitationsRoute, { params: { orgId }, query: { state: ["pending", "expired"] } }),
  });
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedInvitation[]>([]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      const result = await fn();
      if (result && typeof result === "object" && "link" in result) setIssued([result as IssuedInvitation]);
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="text-base">Invitations</CardTitle>
        <InviteDialog
          orgId={orgId}
          iAmOwner={iAmOwner}
          onIssued={async (sent) => {
            setIssued(sent);
            await queryClient.invalidateQueries({ queryKey: key });
          }}
        />
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {issued.length > 0 ? (
          <Alert>
            Invitation e-mailed. The link is shown this once, in case you need to send it yourself:
            <ul className="mt-1 grid gap-1">
              {issued.map((i) => (
                <li key={i.id} className="break-all font-mono text-xs">
                  {i.email}: <span data-testid="invitation-link">{i.link}</span>
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}
        {invitations.data?.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pending invitations.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>E-mail</Th>
                <Th>Role</Th>
                <Th>Invited by</Th>
                <Th>Sent</Th>
                <Th>Expires</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {invitations.data?.items.map((i) => (
                <tr key={i.id}>
                  <Td className="font-mono text-xs">{i.email}</Td>
                  <Td>{i.role}</Td>
                  <Td>{i.invited_by?.name ?? "—"}</Td>
                  <Td>{dateFormat.format(new Date(i.sent_at))}</Td>
                  <Td>{i.state === "expired" ? "expired" : dateFormat.format(new Date(i.expires_at))}</Td>
                  <Td className="text-right whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        act(() => api.call(resendInvitationRoute, { params: { orgId, invitationId: i.id } }))
                      }
                    >
                      Resend
                    </Button>
                    {i.state === "pending" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() =>
                          act(() =>
                            api.call(revokeInvitationRoute, { params: { orgId, invitationId: i.id } }),
                          )
                        }
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function InviteDialog({
  orgId,
  iAmOwner,
  onIssued,
}: {
  orgId: string;
  iAmOwner: boolean;
  onIssued: (sent: IssuedInvitation[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Invitation["role"]>("member");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const list = parseEmails(emails);
    if (list.length === 0) {
      setError("Enter at least one e-mail.");
      return;
    }
    const sent: IssuedInvitation[] = [];
    const failed: string[] = [];
    for (const email of list) {
      try {
        sent.push(await api.call(createInvitationRoute, { params: { orgId }, body: { email, role } }));
      } catch (err) {
        failed.push(`${email}: ${errorMessage(err)}`);
      }
    }
    await onIssued(sent);
    if (failed.length > 0) {
      setError(failed.join(" "));
      setEmails(failed.map((f) => f.split(":")[0]).join("\n"));
    } else {
      setEmails("");
      setOpen(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>Invite member</Button>
      </DialogTrigger>
      <DialogContent title="Invite members" description="Project roles are set per project.">
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <label className="grid gap-1.5 text-sm font-medium">
            E-mails
            <textarea
              className="min-h-20 rounded-md border border-input bg-card px-3 py-2 text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="One per line or comma-separated"
              value={emails}
              onChange={(e) => setEmails(e.target.value)}
            />
          </label>
          <div className="grid gap-1.5">
            <label htmlFor="invite-role" className="text-sm font-medium">
              Organization role
            </label>
            <NativeSelect
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as Invitation["role"])}
            >
              <option value="member">member</option>
              <option value="admin">admin</option>
              {iAmOwner ? <option value="owner">owner</option> : null}
            </NativeSelect>
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Send invitation</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
