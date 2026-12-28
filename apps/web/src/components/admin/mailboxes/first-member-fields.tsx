"use client";

import type { AdminMailboxCheckBody } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";

import {
  AsyncSearchCombobox,
  buildComboboxLabels,
} from "@/components/admin/async-search-combobox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  searchOrganizationsClient,
  searchUsersClient,
} from "@/lib/actions/admin-search/client";
import type { AdminOrganizationOption } from "@/lib/services/admin-organization.service";
import type { AdminUserOption } from "@/lib/services/admin-user.service";

type Access = AdminMailboxCheckBody["memberAccess"];

interface FirstMemberFieldsProps {
  /** Keeps ids apart when two forms share the page. */
  idPrefix?: string;
  organization: AdminOrganizationOption | null;
  onOrganizationChange: (organization: AdminOrganizationOption | null) => void;
  member: AdminUserOption | null;
  onMemberChange: (member: AdminUserOption | null) => void;
  access: Access;
  onAccessChange: (access: Access) => void;
  disabled: boolean;
}

/** The organization a Mailbox belongs to and the first person who opens it. */
export function FirstMemberFields({
  idPrefix = "",
  organization,
  onOrganizationChange,
  member,
  onMemberChange,
  access,
  onAccessChange,
  disabled,
}: FirstMemberFieldsProps) {
  const t = useTranslations("App.Admin.Mailboxes");
  const tOrganization = useTranslations("Components.OrganizationCombobox");
  const tUser = useTranslations("Components.UserCombobox");

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}organization`}>
          {t("Form.organization")}
        </Label>
        <AsyncSearchCombobox<AdminOrganizationOption>
          id={`${idPrefix}organization`}
          value={organization}
          onChange={(next) => {
            onOrganizationChange(next);
            onMemberChange(null);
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
          disabled={disabled}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}member`}>{t("Form.member")}</Label>
          <AsyncSearchCombobox<AdminUserOption>
            // A search opened for another organization must not answer here.
            key={organization?.id}
            id={`${idPrefix}member`}
            aria-describedby={`${idPrefix}member-hint`}
            value={member}
            onChange={onMemberChange}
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
            disabled={disabled || !organization}
          />
          <p
            id={`${idPrefix}member-hint`}
            className="text-muted-foreground text-sm"
          >
            {t("Form.memberHint")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}access`}>{t("Form.access")}</Label>
          <Select
            value={access}
            onValueChange={(value) =>
              onAccessChange(value === "read" ? "read" : "reply")
            }
            disabled={disabled}
          >
            <SelectTrigger id={`${idPrefix}access`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="reply">{t("Form.accessReply")}</SelectItem>
              <SelectItem value="read">{t("Form.accessRead")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </>
  );
}
