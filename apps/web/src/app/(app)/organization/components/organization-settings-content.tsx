import type {
  OrganizationDeletionEvaluation,
  OrganizationRecord,
  StripeCustomerBillingDetails,
} from "@sokosumi/core-client";
import { MemberRole } from "@sokosumi/core-client";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { OrganizationBillingAccessRestricted } from "@/app/organizations/[organizationSlug]/components/organization-billing-access-restricted";
import OrganizationBillingDetails from "@/app/organizations/[organizationSlug]/components/organization-billing-details";
import { OrganizationCoworkerAccess } from "@/app/organizations/[organizationSlug]/components/organization-coworker-access";
import { OrganizationCreditSpendCard } from "@/app/organizations/[organizationSlug]/components/organization-credit-spend";
import OrganizationRemoveButton from "@/app/organizations/[organizationSlug]/components/organization-remove-button";
import { OrganizationSeatSummaryCard } from "@/app/organizations/[organizationSlug]/components/organization-seat-summary";
import { OrganizationVendorGrants } from "@/app/organizations/[organizationSlug]/components/organization-vendor-grants";
import { AdDataConsentSettings } from "@/components/ad-data-consent/ad-data-consent-settings";
import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { BillingPortalErrorToast } from "@/components/billing/billing-portal-error-toast";
import { WorkspaceCoworkerGrantsCard } from "@/components/coworker-grants/workspace-coworker-grants-card";
import { OrganizationLogo } from "@/components/organizations/organization-logo";
import { OrganizationRoleBadge } from "@/components/organizations/role-badge";
import { TeamStandupSettings } from "@/components/team-standup/team-standup-settings";
import { Avatar } from "@/components/ui/avatar";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { coreClient } from "@/lib/clients/core.client";
import { organizationSeatService } from "@/lib/services/organization-seat.service";
import { userService } from "@/lib/services/user.service";
import { cn } from "@/lib/utils";

interface OrganizationSettingsContentProps {
  organization: OrganizationRecord;
}

/**
 * Shared organization settings body for `/organization` (active workspace)
 * and `/organizations/[slug]` (deep link). Callers resolve membership and
 * pass the organization record — no redirect between those routes.
 *
 * Billing, seats, spend, access and deletion live here. The name, logo and
 * DESIGN.md are on Company › Profile; members and invitations on Company › Team.
 */
export async function OrganizationSettingsContent({
  organization,
}: OrganizationSettingsContentProps) {
  const t = await getTranslations("App.Organizations.OrganizationDetail");
  const tBilling = await getTranslations(
    "App.Organizations.OrganizationDetail.BillingDetails",
  );
  const tDeletion = await getTranslations(
    "Components.Organizations.RemoveModal",
  );

  const member = await userService.getMyMemberInOrganization(organization.id);
  if (!member) {
    redirect("/");
  }

  const isOwnerOrAdmin =
    member.role === MemberRole.OWNER || member.role === MemberRole.ADMIN;
  let deletionBlockers: OrganizationDeletionEvaluation["blockers"] = [];
  let deletionPreflightFailed = false;
  let deletionPreflightLoadError: ReactNode | undefined;
  if (member.role === MemberRole.OWNER) {
    try {
      const deletionResponse = await coreClient.getOrganizationDeletion(
        organization.id,
      );
      deletionBlockers = deletionResponse.data.blockers;
    } catch (error) {
      console.error("Failed to load organization deletion blockers", error);
      deletionPreflightFailed = true;
      deletionPreflightLoadError = (
        <CoreAuthReadRetry
          description={tDeletion("preflightError")}
          retryLabel={tDeletion("retry")}
          title={tDeletion("loadErrorTitle")}
        />
      );
    }
  }

  const { data: members } = await coreClient.getOrganizationMembers(
    organization.id,
  );
  // `/organizations/[slug]` can show a workspace other than the active one.
  const isActiveOrganization =
    (await userService.getActiveOrganizationId()) === organization.id;
  const seatSummary = isOwnerOrAdmin
    ? await organizationSeatService.getSeatSummary(organization.id)
    : null;

  let billingDetails: StripeCustomerBillingDetails | undefined;
  let billingDetailsLoadError: ReactNode | undefined;

  if (isOwnerOrAdmin) {
    try {
      const billingDetailsResponse =
        await coreClient.getOrganizationBillingDetails(organization.id);
      billingDetails = billingDetailsResponse.data;
    } catch (error) {
      console.error("Failed to load organization billing details", error);
      billingDetailsLoadError = (
        <CoreAuthReadRetry
          description={tBilling("loadError")}
          retryLabel={tBilling("retry")}
          title={tBilling("loadErrorTitle")}
        />
      );
    }
  }

  return (
    <div className="min-h-full w-full">
      <BillingPortalErrorToast
        generalMessage={tBilling("Errors.general")}
        unauthorizedMessage={tBilling("Errors.unauthorized")}
      />
      {/* Phones: the panel already insets the cards, so the cards take 16px
          instead of 24px and the copy keeps a readable column. */}
      <div
        className={cn(
          HOLDER_CLASS,
          "space-y-6 p-3 max-sm:[&_[data-slot=card-content]]:px-4 max-sm:[&_[data-slot=card-footer]]:px-4 max-sm:[&_[data-slot=card-header]]:px-4",
        )}
      >
        <div className="flex items-center gap-3 px-1">
          <Avatar className="bg-muted size-10 items-center justify-center rounded-xl">
            <OrganizationLogo organization={organization} size={20} />
          </Avatar>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold tracking-tight">
              {organization.name}
            </h1>
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <span>{t("roleIndicator")}</span>
              <OrganizationRoleBadge role={member.role} />
            </div>
          </div>
        </div>
        <AdDataConsentSettings organizationId={organization.id} />
        <TeamStandupSettings
          organizationId={organization.id}
          canEdit={isOwnerOrAdmin}
        />
        {isOwnerOrAdmin ? (
          <OrganizationBillingDetails
            billingDetails={billingDetails}
            billingDetailsLoadError={billingDetailsLoadError}
            organizationId={organization.id}
            organizationSlug={organization.slug}
          />
        ) : (
          <OrganizationBillingAccessRestricted />
        )}
        {isOwnerOrAdmin && seatSummary ? (
          <OrganizationSeatSummaryCard seatSummary={seatSummary} />
        ) : null}
        {isOwnerOrAdmin ? (
          <OrganizationCreditSpendCard organizationId={organization.id} />
        ) : null}
        {isOwnerOrAdmin ? (
          <WorkspaceCoworkerGrantsCard
            organizationId={organization.id}
            organizationSlug={organization.slug}
          />
        ) : null}
        {isOwnerOrAdmin ? (
          <OrganizationVendorGrants organizationId={organization.id} />
        ) : null}
        {isOwnerOrAdmin ? (
          <OrganizationCoworkerAccess organizationId={organization.id} />
        ) : null}
        {member.role === MemberRole.OWNER ? (
          <Card>
            <CardHeader>
              <CardTitle>{t("Deletion.title")}</CardTitle>
              <CardDescription>{t("Deletion.description")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {deletionPreflightLoadError}
              <OrganizationRemoveButton
                organization={organization}
                className="h-8 gap-1.5 px-3 text-xs"
                blockers={deletionBlockers}
                preflightFailed={deletionPreflightFailed}
                otherMemberCount={
                  members.filter((entry) => entry.id !== member.id).length
                }
                isActiveOrganization={isActiveOrganization}
              />
            </CardContent>
          </Card>
        ) : null}
        <div aria-hidden className="h-12 shrink-0" />
      </div>
    </div>
  );
}
