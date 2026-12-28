import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { getComposio } from "@/clients/composio.client";
import { conflict } from "@/helpers/error";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { ga4TaskReplyBody } from "@/lib/seo/google-analytics-task-read";
import { GA4_STATS_TOOL } from "@/lib/seo/native-statistics";
import { withDeadline } from "@/lib/with-deadline";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  integrationFixtureMode,
  listIntegrationTools,
} from "./composio-integration-tools.service";
import {
  propertyChoices,
  readNativeSeoTool,
} from "./project-seo-statistics.service";
import { canReadPrivateSeoMetrics } from "./project-seo-store";
import {
  connectionVersion,
  recordSeoConnectionFailure,
  resolveSeoStatisticsIntegration,
  type SeoStatisticsIntegration,
} from "./seo-connections.service";

/** The GA4 grant a full audit freezes in its stored request. */
export interface AuditGoogleAnalyticsProof {
  propertyId: string;
  connectionVersion: string;
  cmo?: true;
  includePropertyTotals?: boolean;
}

/** The whole check: tool discovery, the property list and one probe report. */
const GA4_AUDIT_CHECK_TIMEOUT_MS = 45_000;
const DAY_MS = 86_400_000;

function skipped(stage: string, error?: unknown) {
  recordCoreWarning(
    { operation: "seo_audit_google_analytics" },
    {
      message: "Google Analytics verification failed.",
      why: "The owner's GA4 property could not be verified before the audit started.",
    },
    {
      stage,
      ...(error !== undefined && { failure: messageSafeErrorFields(error) }),
    },
  );
  return undefined;
}

async function probe(
  integration: SeoStatisticsIntegration,
  propertyId: string,
): Promise<boolean> {
  const tools = await listIntegrationTools(integration, { limit: 100 });
  const choices = await propertyChoices(integration, "ga4", tools);
  if (!choices.properties.some(({ id }) => id === propertyId)) return false;
  const day = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
  // One small report proves this account can read the property. The answer is discarded.
  ga4TaskReplyBody(
    await readNativeSeoTool(
      integration,
      GA4_STATS_TOOL,
      {
        property: propertyId,
        dateRanges: [{ startDate: day, endDate: day }],
        metrics: [{ name: "sessions" }],
        limit: 1,
      },
      tools,
    ),
  );
  return true;
}

/** Only a new request can require verification. A failed probe must stop it before a charge. */
export async function verifyRequestedAnalytics(
  actor: SeoActor,
  propertyId: string | undefined,
  required?: boolean,
) {
  const grant = await checkAuditGoogleAnalytics(actor, propertyId);
  if (required && !grant)
    throw conflict(
      "Check the selected Analytics property or continue without Analytics.",
      {
        kind: CORE_API_ERROR_KINDS.SEO_GA4_UNAVAILABLE,
      },
    );
  return grant;
}

/**
 * The GA4 grant for one full audit, or undefined. GA4 is optional: this never
 * throws, and any failure only leaves the audit without Google Analytics reads.
 * The owner's Google data choice covers Search Console totals only, so a new
 * grant never carries includePropertyTotals: its reads stay on the audit pages.
 */
export async function checkAuditGoogleAnalytics(
  actor: SeoActor,
  propertyId: string | undefined,
): Promise<AuditGoogleAnalyticsProof | undefined> {
  if (!propertyId) return undefined;
  let integration: SeoStatisticsIntegration | null = null;
  try {
    if (integrationFixtureMode() || !(await getComposio()))
      return skipped("unavailable");
    if (!(await canReadPrivateSeoMetrics(actor))) return skipped("private");
    integration = await resolveSeoStatisticsIntegration(actor, "ga4");
    if (!integration) return skipped("not_connected");
    const readable = await withDeadline(
      probe(integration, propertyId),
      GA4_AUDIT_CHECK_TIMEOUT_MS,
      "Google Analytics check timed out",
    );
    if (!readable) return skipped("property");
    return {
      propertyId,
      connectionVersion: connectionVersion(integration),
    };
  } catch (error) {
    if (integration)
      await recordSeoConnectionFailure(actor, "ga4", integration).catch(
        () => undefined,
      );
    return skipped("read", error);
  }
}
