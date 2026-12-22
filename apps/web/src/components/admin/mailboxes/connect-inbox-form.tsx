"use client";

import type {
  AdminMailboxCheck,
  AdminMailboxCheckBody,
  AdminMailboxInboxList,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import {
  AsyncSearchCombobox,
  buildComboboxLabels,
} from "@/components/admin/async-search-combobox";
import { ReasonField } from "@/components/admin/reason-field";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  checkAdminMailboxAction,
  connectAdminMailboxAction,
} from "@/lib/actions/admin-mailboxes/action";
import {
  searchOrganizationsClient,
  searchUsersClient,
} from "@/lib/actions/admin-search/client";
import type { AdminOrganizationOption } from "@/lib/services/admin-organization.service";
import type { AdminUserOption } from "@/lib/services/admin-user.service";

interface ConnectInboxFormProps {
  inboxes: AdminMailboxInboxList;
}

/** What Core checked, with the body it checked: the dialog connects exactly that. */
interface Checked {
  body: AdminMailboxCheckBody;
  plan: AdminMailboxCheck;
}

export function ConnectInboxForm({ inboxes }: ConnectInboxFormProps) {
  const t = useTranslations("App.Admin.Mailboxes");
  const tOrganization = useTranslations("Components.OrganizationCombobox");
  const tUser = useTranslations("Components.UserCombobox");

  const [inboxId, setInboxId] = useState("");
  const [organization, setOrganization] =
    useState<AdminOrganizationOption | null>(null);
  const [member, setMember] = useState<AdminUserOption | null>(null);
  const [access, setAccess] =
    useState<AdminMailboxCheckBody["memberAccess"]>("reply");
  const [reason, setReason] = useState("");
  // Null until Core says this inbox needs the reason.
  const [reservedReason, setReservedReason] = useState<string | null>(null);
  const [historyReason, setHistoryReason] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [pending, setPending] = useState<"check" | "connect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function resetInbox(next: string) {
    setInboxId(next);
    setReservedReason(null);
    setHistoryReason(null);
    setError(null);
  }

  async function handleCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !inboxId || !organization || !member) return;
    const body: AdminMailboxCheckBody = {
      inboxId,
      organizationId: organization.id,
      memberUserId: member.id,
      memberAccess: access,
      reason,
      ...(reservedReason ? { allowReserved: reservedReason } : {}),
      ...(historyReason ? { historyAuthorized: historyReason } : {}),
    };
    setPending("check");
    setError(null);
    try {
      const result = await checkAdminMailboxAction({ body });
      if (result.ok) {
        setChecked({ body, plan: result.value });
      } else if (
        result.error.kind ===
        CORE_API_ERROR_KINDS.MAILBOX_RESERVED_REASON_REQUIRED
      ) {
        setReservedReason("");
      } else if (
        result.error.kind ===
        CORE_API_ERROR_KINDS.MAILBOX_HISTORY_REASON_REQUIRED
      ) {
        setHistoryReason("");
      } else {
        setError(result.error.message ?? t("Form.checkError"));
      }
    } catch {
      setError(t("Form.checkError"));
    } finally {
      setPending(null);
    }
  }

  async function handleConnect({ body, plan }: Checked) {
    if (pending) return;
    setPending("connect");
    try {
      const result = await connectAdminMailboxAction({
        body: { ...body, confirmation: plan.confirmation },
      });
      if (result.ok) {
        toast.success(t("Confirm.success", { address: plan.address }));
        resetInbox("");
        setOrganization(null);
        setMember(null);
        setReason("");
      } else {
        setError(result.error.message ?? t("Confirm.error"));
      }
    } catch {
      setError(t("Confirm.error"));
    } finally {
      setChecked(null);
      setPending(null);
    }
  }

  const busy = pending !== null;
  const accessLabel = {
    read: t("Form.accessRead"),
    reply: t("Form.accessReply"),
  };

  return (
    <form onSubmit={handleCheck} className="space-y-6">
      <div className="space-y-2">
        <Label htmlFor="inbox">{t("Form.inbox")}</Label>
        <Select value={inboxId} onValueChange={resetInbox} disabled={busy}>
          <SelectTrigger id="inbox" className="w-full">
            <SelectValue placeholder={t("Form.inboxPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {inboxes.map((inbox) => (
              <SelectItem key={inbox.id} value={inbox.id}>
                <span>{inbox.address}</span>
                <span className="text-muted-foreground">{inbox.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="organization">{t("Form.organization")}</Label>
        <AsyncSearchCombobox<AdminOrganizationOption>
          id="organization"
          value={organization}
          onChange={(next) => {
            setOrganization(next);
            setMember(null);
          }}
          search={searchOrganizationsClient}
          getKey={(option) => option.id}
          getTriggerLabel={(option) => `${option.name} (${option.slug})`}
          renderOption={(option) => (
            <span className="flex flex-col">
              <span>{option.name}</span>
              <span className="text-muted-foreground text-xs">
                {option.slug}
              </span>
            </span>
          )}
          labels={buildComboboxLabels(tOrganization)}
          disabled={busy}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="member">{t("Form.member")}</Label>
          <AsyncSearchCombobox<AdminUserOption>
            // A search opened for another organization must not answer here.
            key={organization?.id}
            id="member"
            aria-describedby="member-hint"
            value={member}
            onChange={setMember}
            search={(query) => searchUsersClient(query, organization?.id)}
            getKey={(option) => option.id}
            getTriggerLabel={(option) => `${option.name} (${option.email})`}
            renderOption={(option) => (
              <span className="flex flex-col">
                <span>{option.name}</span>
                <span className="text-muted-foreground text-xs">
                  {option.email}
                </span>
              </span>
            )}
            labels={buildComboboxLabels(tUser, {
              placeholder: organization
                ? t("Form.memberPlaceholder")
                : t("Form.memberNeedsOrganization"),
            })}
            disabled={busy || !organization}
          />
          <p id="member-hint" className="text-muted-foreground text-sm">
            {t("Form.memberHint")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="access">{t("Form.access")}</Label>
          <Select
            value={access}
            onValueChange={(value) =>
              setAccess(value === "read" ? "read" : "reply")
            }
            disabled={busy}
          >
            <SelectTrigger id="access" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="reply">{accessLabel.reply}</SelectItem>
              <SelectItem value="read">{accessLabel.read}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <ReasonField
        id="reason"
        label={t("Form.reason")}
        hint={t("Form.reasonHint")}
        value={reason}
        onChange={setReason}
        disabled={busy}
      />
      <div aria-live="polite" className="space-y-6 empty:hidden">
        {reservedReason !== null ? (
          <ReasonField
            id="reserved-reason"
            label={t("Form.reservedReason")}
            hint={t("Form.reservedReasonHint")}
            value={reservedReason}
            onChange={setReservedReason}
            disabled={busy}
          />
        ) : null}
        {historyReason !== null ? (
          <ReasonField
            id="history-reason"
            label={t("Form.historyReason")}
            hint={t("Form.historyReasonHint")}
            value={historyReason}
            onChange={setHistoryReason}
            disabled={busy}
          />
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}

      <Button
        type="submit"
        disabled={
          busy || !inboxId || !organization || !member || !reason.trim()
        }
        loading={pending === "check"}
      >
        {t("Form.check")}
      </Button>

      <AlertDialog
        open={checked !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setChecked(null);
        }}
      >
        {checked ? (
          <AlertDialogContent data-sentry-block>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Confirm.title")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("Confirm.description")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t("Confirm.address")}</dt>
              <dd className="font-medium break-all">{checked.plan.address}</dd>
              <dt className="text-muted-foreground">
                {t("Confirm.organization")}
              </dt>
              <dd className="break-words">
                {checked.plan.organizationName} ({checked.plan.organizationSlug}
                )
              </dd>
              <dt className="text-muted-foreground">{t("Confirm.member")}</dt>
              <dd className="break-words">
                {checked.plan.memberName} ({checked.plan.memberEmail})
              </dd>
              <dt className="text-muted-foreground">{t("Confirm.access")}</dt>
              <dd>{accessLabel[checked.body.memberAccess]}</dd>
            </dl>
            {checked.plan.isReserved ||
            checked.plan.hasHistory ||
            !checked.plan.memberCanOpen ? (
              <ul className="text-destructive list-disc space-y-1 pl-5 text-sm">
                {checked.plan.isReserved ? (
                  <li>{t("Confirm.reservedWarning")}</li>
                ) : null}
                {checked.plan.hasHistory ? (
                  <li>{t("Confirm.historyWarning")}</li>
                ) : null}
                {checked.plan.memberCanOpen ? null : (
                  <li>{t("Confirm.memberWarning")}</li>
                )}
              </ul>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>
                {t("Confirm.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                loading={pending === "connect"}
                onClick={(event) => {
                  // The dialog stays open until Core answers.
                  event.preventDefault();
                  void handleConnect(checked);
                }}
              >
                {t("Confirm.submit")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </form>
  );
}
