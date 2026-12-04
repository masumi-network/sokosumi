import { TaskEventStatus, TaskStatus } from "@sokosumi/core-client";

// Worker start-admission receipts append a trailing UUID for idempotent reconciliation (SPEC V345);
// hide it from humans in the activity feed while keeping the stored comment intact.
const START_REFERENCE_FOOTER =
  /(?:\r?\n){2}Start reference: [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*$/i;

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
