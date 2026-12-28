"use client";

import type { AdminMailboxCreateBody } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import { ReasonField } from "@/components/admin/reason-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createAdminMailboxAction } from "@/lib/actions/admin-mailboxes/action";
import type { AdminOrganizationOption } from "@/lib/services/admin-organization.service";
import type { AdminUserOption } from "@/lib/services/admin-user.service";

import { FirstMemberFields } from "./first-member-fields";

/** Core's limits on the address before the @ and on the sender name. */
const NAME_MAX_LENGTH = 64;
const LOCAL_PART_PATTERN = "[A-Za-z0-9]+([._\\-][A-Za-z0-9]+)*";

export function CreateMailboxForm() {
  const t = useTranslations("App.Admin.Mailboxes");

  const [localPart, setLocalPart] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [organization, setOrganization] =
    useState<AdminOrganizationOption | null>(null);
  const [member, setMember] = useState<AdminUserOption | null>(null);
  const [access, setAccess] =
    useState<AdminMailboxCreateBody["memberAccess"]>("reply");
  const [reason, setReason] = useState("");
  // Null until Core says this address needs the reason.
  const [reservedReason, setReservedReason] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function changeLocalPart(next: string) {
    setLocalPart(next);
    setReservedReason(null);
    setError(null);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !organization || !member) return;
    setPending(true);
    setError(null);
    try {
      const result = await createAdminMailboxAction({
        body: {
          localPart,
          displayName,
          organizationId: organization.id,
          memberUserId: member.id,
          memberAccess: access,
          reason,
          ...(reservedReason ? { allowReserved: reservedReason } : {}),
        },
      });
      if (result.ok) {
        toast.success(t("Create.success", { address: result.value.address }));
        changeLocalPart("");
        setDisplayName("");
        setOrganization(null);
        setMember(null);
        setReason("");
      } else if (
        result.error.kind ===
        CORE_API_ERROR_KINDS.MAILBOX_RESERVED_REASON_REQUIRED
      ) {
        setReservedReason("");
      } else {
        setError(result.error.message ?? t("Create.error"));
      }
    } catch {
      setError(t("Create.error"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleCreate} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="create-local-part">{t("Create.localPart")}</Label>
          <Input
            id="create-local-part"
            required
            value={localPart}
            onChange={(event) => changeLocalPart(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            pattern={LOCAL_PART_PATTERN}
            title={t("Create.localPartHint")}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            disabled={pending}
            aria-describedby="create-local-part-hint"
          />
          <p
            id="create-local-part-hint"
            className="text-muted-foreground text-sm"
          >
            {t("Create.localPartHint")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="create-display-name">{t("Create.displayName")}</Label>
          <Input
            id="create-display-name"
            required
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            pattern="[^:<>@]+"
            title={t("Create.displayNameHint")}
            autoComplete="off"
            disabled={pending}
            aria-describedby="create-display-name-hint"
          />
          <p
            id="create-display-name-hint"
            className="text-muted-foreground text-sm"
          >
            {t("Create.displayNameHint")}
          </p>
        </div>
      </div>

      <FirstMemberFields
        idPrefix="create-"
        organization={organization}
        onOrganizationChange={setOrganization}
        member={member}
        onMemberChange={setMember}
        access={access}
        onAccessChange={setAccess}
        disabled={pending}
      />

      <ReasonField
        id="create-reason"
        label={t("Form.reason")}
        hint={t("Create.reasonHint")}
        value={reason}
        onChange={setReason}
        disabled={pending}
      />
      <div aria-live="polite" className="empty:hidden">
        {reservedReason !== null ? (
          <ReasonField
            id="create-reserved-reason"
            label={t("Form.reservedReason")}
            hint={t("Form.reservedReasonHint")}
            value={reservedReason}
            onChange={setReservedReason}
            disabled={pending}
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
          pending ||
          !localPart.trim() ||
          !displayName.trim() ||
          !organization ||
          !member ||
          !reason.trim()
        }
        loading={pending}
      >
        {t("Create.submit")}
      </Button>
    </form>
  );
}
