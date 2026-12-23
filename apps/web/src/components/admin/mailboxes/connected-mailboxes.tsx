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
import {
  closeAdminMailboxAction,
  disconnectAdminMailboxAction,
} from "@/lib/actions/admin-mailboxes/action";

type Mailbox = AdminMailboxList[number];

export function ConnectedMailboxes({
  mailboxes,
}: {
  mailboxes: AdminMailboxList;
}) {
  const t = useTranslations("App.Admin.Mailboxes.Connected");
  const tClose = useTranslations("App.Admin.Mailboxes.Close");
  const [selected, setSelected] = useState<Mailbox | null>(null);
  const [isClose, setIsClose] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function select(mailbox: Mailbox | null, close = false) {
    setSelected(mailbox);
    setIsClose(close);
    setReason("");
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !selected || !reason.trim()) return;
    setPending(true);
    setError(null);
    const { id, address } = selected;
    const failed = isClose ? tClose("error") : t("error");
    try {
      if (isClose) {
        const result = await closeAdminMailboxAction({ id, reason });
        if (!result.ok) return setError(failed);
        if (result.value.closed) toast.success(tClose("success", { address }));
        else toast.error(tClose("unfinished", { address }));
      } else {
        const result = await disconnectAdminMailboxAction({ id, reason });
        if (!result.ok) return setError(failed);
        toast.success(t("success", { address }));
      }
      select(null);
    } catch {
      setError(failed);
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
              {mailbox.closing ? (
                <p className="text-destructive text-sm">{tClose("closing")}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              {mailbox.closing ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t("disconnectNamed", {
                    address: mailbox.address,
                  })}
                  onClick={() => select(mailbox)}
                >
                  {t("disconnect")}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                aria-label={tClose(
                  mailbox.closing ? "finishNamed" : "closeNamed",
                  { address: mailbox.address },
                )}
                onClick={() => select(mailbox, true)}
              >
                {tClose(mailbox.closing ? "finish" : "close")}
              </Button>
            </div>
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
            <form onSubmit={handleSubmit} className="space-y-4">
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">
                  {isClose
                    ? tClose("title", { address: selected.address })
                    : t("title", { address: selected.address })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {isClose
                    ? tClose("warning")
                    : selected.organizationName
                      ? t("access", { organization: selected.organizationName })
                      : t("accessDeleted")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {isClose ? (
                  <>
                    <li>{tClose("removed")}</li>
                    <li>{tClose("resend")}</li>
                    <li>
                      {tClose(selected.closing ? "addressFinish" : "address")}
                    </li>
                  </>
                ) : (
                  <>
                    <li>{t("kept")}</li>
                    <li>{t("again")}</li>
                  </>
                )}
              </ul>
              <ReasonField
                id="mailbox-reason"
                label={t("reason")}
                hint={isClose ? tClose("reasonHint") : t("reasonHint")}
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
                  {isClose ? tClose("submit") : t("disconnect")}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </>
  );
}
