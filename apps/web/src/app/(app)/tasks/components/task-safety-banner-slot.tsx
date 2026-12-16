import type { MemberWithOrganization, Task } from "@sokosumi/core-client";
import {
  TaskPaymentClaimDisputeStatus,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
} from "@sokosumi/core-client";
import { getTranslations } from "next-intl/server";
import {
  buildWorkspaceApprovalReviewHref,
  canApproveWorkspaceAccess,
  resolveViewerOrganizationMembership,
  VENDOR_GRANT_REVIEW_HASH,
} from "@/lib/utils/workspace-approval";
import { TaskPaymentDisputeStrip } from "./task-payment-dispute-strip";
import { TaskSpendApprovalBar } from "./task-spend-approval-bar";
import { TaskVendorGrantApprovalBanner } from "./task-vendor-grant-approval-banner";
import { TaskVendorGrantPendingInfoBanner } from "./task-vendor-grant-pending-info-banner";
import { TaskViewTracker } from "./task-view-tracker";

interface TaskSafetyBannerSlotProps {
  task: Task;
  forceReadOnly: boolean;
  membersPromise: Promise<MemberWithOrganization[]>;
  sessionPromise: Promise<{ user: { id: string } } | null>;
}

function resolveAssigneeDisplayName(
  assignee: Task["assignee"],
  personalAssistantFallback: string,
): string | null {
  if (!assignee) return null;
  if (assignee.type === "sokoBot") {
    return assignee.sokoBot.name?.trim() || personalAssistantFallback;
  }
  if (assignee.type === "user") {
    return assignee.user.name ?? null;
  }
  return assignee.coworker.name ?? null;
}

export async function TaskSafetyBannerSlot({
  task,
  forceReadOnly,
  membersPromise,
  sessionPromise,
}: TaskSafetyBannerSlotProps) {
  const [members, session, tTasks] = await Promise.all([
    membersPromise,
    sessionPromise,
    getTranslations("App.Tasks"),
  ]);

  if (!session?.user.id) {
    return null;
  }

  const personalAssistantFallback = tTasks("personalAssistant");
  const assigneeName = resolveAssigneeDisplayName(
    task.assignee,
    personalAssistantFallback,
  );
  const orgId = task.workspace.organizationId ?? null;
  const viewerMembership = resolveViewerOrganizationMembership(orgId, members);
  const canApproveWorkspace = canApproveWorkspaceAccess({
    organizationId: orgId,
    isAuthenticated: true,
    viewerMembership,
    taskOwnerId: task.ownerId,
    sessionUserId: session.user.id,
  });
  const billingOrgId = task.organizationId ?? null;
  const billingMembership =
    billingOrgId === orgId
      ? viewerMembership
      : resolveViewerOrganizationMembership(billingOrgId, members);
  const canApproveBillingWorkspace =
    billingOrgId === orgId
      ? canApproveWorkspace
      : canApproveWorkspaceAccess({
          organizationId: billingOrgId,
          isAuthenticated: true,
          viewerMembership: billingMembership,
          taskOwnerId: task.ownerId,
          sessionUserId: session.user.id,
        });
  const isTaskOwner = session.user.id === task.ownerId;
  const canActOnSpend =
    !forceReadOnly && (isTaskOwner || canApproveBillingWorkspace);

  const pendingSpendApproval =
    task.pendingSpendApproval?.status === TaskSpendApprovalStatus.PENDING
      ? task.pendingSpendApproval
      : null;
  const paymentClaims = task.paymentClaims ?? [];
  const hasOpenDisputeWindow = paymentClaims.some(
    (claim) =>
      claim.disputeStatus === TaskPaymentClaimDisputeStatus.OPEN_WINDOW,
  );

  const showVendorGrantBanner =
    !forceReadOnly &&
    task.status === "GRANT_PENDING" &&
    Boolean(task.pendingVendorGrantId);
  const reviewHref = showVendorGrantBanner
    ? buildWorkspaceApprovalReviewHref({
        organizationId: orgId,
        organizationSlug: viewerMembership?.organization.slug,
        hash: VENDOR_GRANT_REVIEW_HASH,
      })
    : null;

  return (
    <>
      <TaskViewTracker
        taskId={task.id}
        shouldRecord={!forceReadOnly && isTaskOwner && hasOpenDisputeWindow}
      />

      {showVendorGrantBanner && task.pendingVendorGrantId ? (
        canApproveWorkspace && reviewHref ? (
          <TaskVendorGrantApprovalBanner
            grantId={task.pendingVendorGrantId}
            coworkerName={assigneeName}
            organizationId={orgId}
            reviewHref={reviewHref}
          />
        ) : (
          <TaskVendorGrantPendingInfoBanner coworkerName={assigneeName} />
        )
      ) : null}

      {pendingSpendApproval ? (
        <TaskSpendApprovalBar
          taskId={task.id}
          approval={pendingSpendApproval}
          canApprove={
            canActOnSpend &&
            (pendingSpendApproval.reason !==
              TaskSpendApprovalReason.CAP_EXCEEDED ||
              canApproveBillingWorkspace)
          }
          canDeny={canActOnSpend}
          canRaiseDailyCap={canApproveBillingWorkspace}
        />
      ) : null}

      {paymentClaims.length > 0 ? (
        <TaskPaymentDisputeStrip
          taskId={task.id}
          coworkerName={assigneeName}
          claims={paymentClaims}
          canDispute={canActOnSpend}
          canPauseCoworker={canApproveWorkspace || canApproveBillingWorkspace}
        />
      ) : null}
    </>
  );
}
