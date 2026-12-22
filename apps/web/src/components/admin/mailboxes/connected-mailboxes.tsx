"use client";

import type { AdminMailboxList } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import { ReasonField } from "@/components/admin/reason-field";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { disconnectAdminMailboxAction } from "@/lib/actions/admin-mailboxes/action";

export function ConnectedMailboxes({
  mailboxes,
}: {
  mailboxes: AdminMailboxList;
}) {
  const t = useTranslations("App.Admin.Mailboxes.Connected");
  const [selected, setSelected] = useState<AdminMailboxList[number] | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function select(mailbox: AdminMailboxList[number] | null) {
    setSelected(mailbox);
    setReason("");
    setError(null);
  }

  async function handleDisconnect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !selected || !reason.trim()) return;
    setPending(true);
    setError(null);
    try {
      const result = await disconnectAdminMailboxAction({
        id: selected.id,
        reason,
      });
      if (result.ok) {
        toast.success(t("success", { address: selected.address }));
        select(null);
      } else {
        setError(t("error"));
      }
    } catch {
      setError(t("error"));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <ul className="divide-y">
        {mailboxes.map((mailbox) => (
          <li
            key={mailbox.id}
            className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="font-medium break-all">{mailbox.address}</p>
              <p className="text-muted-foreground text-sm break-words">
                {mailbox.organizationName ?? t("organizationDeleted")}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              aria-label={t("disconnectNamed", { address: mailbox.address })}
              onClick={() => select(mailbox)}
            >
              {t("disconnect")}
            </Button>
          </li>
        ))}
      </ul>

      <AlertDialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !pending) select(null);
        }}
      >
        {selected ? (
          <AlertDialogContent data-sentry-block>
            <form onSubmit={handleDisconnect} className="space-y-4">
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">
                  {t("title", { address: selected.address })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {selected.organizationName
                    ? t("access", { organization: selected.organizationName })
                    : t("accessDeleted")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                <li>{t("kept")}</li>
                <li>{t("again")}</li>
              </ul>
              <ReasonField
                id="disconnect-reason"
                label={t("reason")}
                hint={t("reasonHint")}
                value={reason}
                onChange={setReason}
                disabled={pending}
              />
              {error ? (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel type="button" disabled={pending}>
                  {t("cancel")}
                </AlertDialogCancel>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={!reason.trim()}
                  loading={pending}
                >
                  {t("disconnect")}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </>
  );
}
