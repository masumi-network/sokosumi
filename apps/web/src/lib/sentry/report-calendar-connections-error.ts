import * as Sentry from "@sentry/nextjs";

import { CoreApiRequestError } from "@/lib/clients/core.request";

/**
 * Core client errors can carry response text in any string field, so only the
 * numeric status leaves the app.
 */
export function reportCalendarConnectionsError(error: unknown): void {
  Sentry.captureException(new Error("Calendar connections read failed"), {
    extra: {
      status: error instanceof CoreApiRequestError ? error.status : undefined,
    },
  });
}
