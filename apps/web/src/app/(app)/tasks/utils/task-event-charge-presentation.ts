import { TaskEventStatus, TaskStatus } from "@sokosumi/core-client";

// Worker start-admission receipts append a trailing UUID for idempotent reconciliation (SPEC V345);
// hide it from humans in the activity feed while keeping the stored comment intact.
const START_REFERENCE_FOOTER =
  /(?:\r?\n){2}Start reference: [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*$/i;

// Internal worker billing notices are matched by Core for /admin/seo-alerts (admin-seo-billing.ts);
// hide them from regular users in task activity feeds while leaving the stored events intact.
const INTERNAL_SEO_COST_PENDING_COMMENTS: ReadonlySet<string> = new Set([
  "The audit is finished. We are checking the final cost, then we attach the report. No credits are charged until then.",
  "The analysis ran. We are verifying its cost receipts before we attach the Report. No credits have been charged. If we cannot verify the cost within 2 hours, this Task fails at no charge.",
  "The audit finished. Its final price is pending while we verify the cost receipts. No credits have been charged.",
]);

export function isInternalTaskActivityEvent(event: {
  comment?: string | null;
  status?: string | null;
  credits?: number | null;
}): boolean {
  if (event.status != null || event.credits != null || !event.comment) {
    return false;
  }
  return INTERNAL_SEO_COST_PENDING_COMMENTS.has(event.comment.trim());
}

export function formatTaskEventComment(
  comment: string | null | undefined,
  status?: string | null,
): string | null {
  if (!comment) return null;
  const cleaned =
    status === TaskStatus.RUNNING
      ? comment.replace(START_REFERENCE_FOOTER, "")
      : comment;
  return cleaned.trim() ? cleaned : null;
}

interface TaskEventChargePresentationInput {
  comment?: string | null;
  status?: string | null;
  credits?: number | null;
  transactionId?: string | null;
}

export type TaskEventChargeActionKind =
  | "createdTask"
  | "commented"
  | "updatedStatus"
  | "charged";

export interface TaskEventChargePresentation {
  hasComment: boolean;
  hasCharge: boolean;
  isAttemptedCharge: boolean;
  actionKind: TaskEventChargeActionKind;
  shouldShowSecondaryChargeLine: boolean;
}

/**
 * Shared action / charge-line rules for authenticated task activity and
 * public shared-task timelines.
 */
export function getTaskEventChargePresentation(
  event: TaskEventChargePresentationInput,
): TaskEventChargePresentation {
  const hasComment = Boolean(
    formatTaskEventComment(event.comment, event.status),
  );
  const isCreatedEvent = event.status === TaskEventStatus.CREATED;
  const hasStatus = event.status != null && !isCreatedEvent;
  const hasCharge = event.credits != null;
  const isAttemptedCharge = hasCharge && event.transactionId == null;

  const actionKind: TaskEventChargeActionKind = isCreatedEvent
    ? "createdTask"
    : hasStatus
      ? "updatedStatus"
      : hasComment
        ? "commented"
        : hasCharge
          ? "charged"
          : "updatedStatus";

  return {
    hasComment,
    hasCharge,
    isAttemptedCharge,
    actionKind,
    shouldShowSecondaryChargeLine: hasCharge && (hasComment || hasStatus),
  };
}
