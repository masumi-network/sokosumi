import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import {
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { WebAnalyticsError } from "@/lib/seo/web-analytics";
import { withDeadline } from "@/lib/with-deadline";
import type { SeoWebAnalyticsProvider } from "@/schemas/seo-connection.schema";

/** The whole provider step: a site list or one report. */
const READ_TIMEOUT_MS = 45_000;

/** Runs one provider step and turns its failure into a safe answer. Provider text never leaves Core. */
export async function runWebAnalytics<T>(
  provider: SeoWebAnalyticsProvider,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await withDeadline(
      run(),
      READ_TIMEOUT_MS,
      "Web analytics read timed out",
    );
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    recordCoreWarning(
      { operation: "seo_web_analytics" },
      {
        message: "Web analytics could not be read.",
        why: "The provider refused, failed or answered in an unknown format.",
      },
      {
        provider,
        ...(error instanceof WebAnalyticsError && { reason: error.reason }),
        failure: messageSafeErrorFields(error),
      },
    );
    if (error instanceof WebAnalyticsError && error.reason === "rate_limited")
      throw tooManyRequests(
        "The analytics provider is rate limited. Retry later.",
      );
    if (error instanceof WebAnalyticsError && error.reason === "refused")
      throw unprocessableEntity("This key cannot read this analytics data.", {
        kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_REFUSED,
      });
    throw serviceUnavailable("Web analytics could not be read. Retry.");
  }
}
