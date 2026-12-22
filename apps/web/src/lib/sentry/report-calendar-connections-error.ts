import * as Sentry from "@sentry/nextjs";

import { CoreApiRequestError } from "@/lib/clients/core.request";

/**
 * Core client errors can carry response text in any string field, so only the
 * numeric status leaves the app.
 *
 * A 403 is not reported: for a signed-in person it means Core found no
 * workspace for the session ("Workspace is missing"). The app frame sends a
 * person with no workspace at all to setup. Someone with an organization but no
 * personal workspace and no active organization passes the frame, and the
 * connections page shows them an empty list.
 */
export function reportCalendarConnectionsError(error: unknown): void {
  const status =
    error instanceof CoreApiRequestError ? error.status : undefined;
  if (status === 403) return;
  Sentry.captureException(new Error("Calendar connections read failed"), {
    extra: { status },
  });
}
