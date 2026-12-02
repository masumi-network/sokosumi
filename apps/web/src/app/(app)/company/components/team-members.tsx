import type {
  OrganizationInviteLink,
  PendingInvitation,
} from "@sokosumi/core-client";
import { MemberRole } from "@sokosumi/core-client";
import { ResultAsync } from "neverthrow";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import OrganizationInviteButton from "@/app/organizations/[organizationSlug]/components/organization-invite-button";
import { OrganizationInviteLinks } from "@/app/organizations/[organizationSlug]/components/organization-invite-links";
import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import MembersTable from "@/components/members-table/members-table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { coreClient } from "@/lib/clients/core.client";
import { organizationService } from "@/lib/services/organization.service";
import { organizationSeatService } from "@/lib/services/organization-seat.service";
import { userService } from "@/lib/services/user.service";
import { cn } from "@/lib/utils";

/**
 * The organization's accounts: who has one, who is invited, and the invite
 * links owners and admins hand out. Lives under Team so the people who work
 * here and the accounts they sign in with are read on one page.
 */
export async function TeamMembers({
  organizationId,
}: {
  organizationId: string;
}) {
  const [tMembers, tInviteLinks, member] = await Promise.all([
    getTranslations("Components.MembersTable"),
    getTranslations("App.Organizations.OrganizationDetail.InviteLinks"),
    userService.getMyMemberInOrganization(organizationId),
  ]);
  if (!member) return null;
  const isOwnerOrAdmin =
    member.role === MemberRole.OWNER || member.role === MemberRole.ADMIN;

  let pendingInvitations: PendingInvitation[] = [];
  let inviteLinks: OrganizationInviteLink[] = [];
  let inviteLinksLoadError: ReactNode | undefined;
  if (isOwnerOrAdmin) {
    const [pendingResult, inviteLinksResult] = await Promise.all([
      ResultAsync.fromPromise(
        organizationService.getPendingInvitations(organizationId),
        (error: unknown) => error,
      ),
      ResultAsync.fromPromise(
        organizationService.getOrganizationInviteLinks(organizationId),
        (error: unknown) => error,
      ),
    ]);
    if (pendingResult.isOk()) pendingInvitations = pendingResult.value;
    else
      console.error("Failed to get pending invitations", pendingResult.error);
    if (inviteLinksResult.isOk()) inviteLinks = inviteLinksResult.value;
    else {
      console.error(
        "Failed to get organization invite links",
        inviteLinksResult.error,
      );
      inviteLinksLoadError = (
        <CoreAuthReadRetry
          description={tInviteLinks("loadError")}
          retryLabel={tInviteLinks("retry")}
          title={tInviteLinks("loadErrorTitle")}
        />
      );
    }
  }

  const [{ data: members }, seatSummary] = await Promise.all([
    coreClient.getOrganizationMembers(organizationId),
    isOwnerOrAdmin
      ? organizationSeatService.getSeatSummary(organizationId)
      : null,
  ]);

  return (
    <div className={cn(HOLDER_CLASS, "flex flex-col gap-3 p-3")}>
      {/* Focus target for the blocked-deletion dialog's "Go to members". */}
      <Card
        id="members"
        tabIndex={-1}
        aria-labelledby="members-title"
        className="scroll-mt-24 outline-none"
      >
        <CardHeader className="flex flex-wrap items-center justify-between gap-3 max-sm:px-4">
          <CardTitle>
            <h3 id="members-title" className="flex items-baseline gap-2">
              {tMembers("title")}
              <span className="text-muted-foreground text-sm font-normal tabular-nums">
                {members.length}
              </span>
            </h3>
          </CardTitle>
          {isOwnerOrAdmin ? (
            <div className="flex items-center gap-1.5">
              <OrganizationInviteButton
                organizationId={organizationId}
                className="h-7 px-2.5 text-xs"
              />
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="max-sm:px-4">
          <MembersTable
            me={member}
            members={members}
            pendingInvitations={pendingInvitations}
            showSeatManagement={isOwnerOrAdmin && seatSummary?.paidPlan != null}
            unusedSeats={seatSummary?.unusedSeats ?? 0}
          />
        </CardContent>
      </Card>
      {isOwnerOrAdmin ? (
        <OrganizationInviteLinks
          organizationId={organizationId}
          inviteLinks={inviteLinks}
          inviteLinksLoadError={inviteLinksLoadError}
        />
      ) : null}
    </div>
  );
}
