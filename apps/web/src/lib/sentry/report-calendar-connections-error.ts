import * as Sentry from "@sentry/nextjs";

import { CoreApiRequestError } from "@/lib/clients/core.request";

/**
 * Core client errors can carry response text in `message` and `details`, so
 * only these fields leave the app.
 */
export function reportCalendarConnectionsError(error: unknown): void {
  const core = error instanceof CoreApiRequestError ? error : undefined;
  Sentry.captureException(new Error("Calendar connections read failed"), {
    extra: {
      errorName: error instanceof Error ? error.name : typeof error,
      status: core?.status,
      kind: core?.kind,
      requestId: core?.requestId,
    },
  });
}
