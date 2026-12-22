import * as Sentry from "@sentry/nextjs";

import { CoreApiRequestError } from "@/lib/clients/core.request";

/**
 * Core client errors can carry response text in any string field, so only the
 * numeric status leaves the app.
 *
 * A 403 is not reported: for a signed-in person Core answers it only when the
 * session has no workspace ("Workspace is missing"), and the app frame sends a
 * person with none to setup.
 */
export function reportCalendarConnectionsError(error: unknown): void {
  const status =
    error instanceof CoreApiRequestError ? error.status : undefined;
  if (status === 403) return;
  Sentry.captureException(new Error("Calendar connections read failed"), {
    extra: { status },
  });
}
