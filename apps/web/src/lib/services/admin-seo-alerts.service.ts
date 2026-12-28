import "server-only";

import {
  getAdminSeoAuditStep,
  getAdminSeoAuditTimeline,
  type ListAdminSeoActionImpactData,
  type ListAdminSeoAlertsData,
  listAdminSeoActionImpact,
  listAdminSeoAlerts,
  type MarkAdminSeoAlertHandledData,
  markAdminSeoAlertHandled,
  reopenAdminSeoAlert,
} from "@sokosumi/core-client";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { executeCoreOperation } from "@/lib/clients/core.request";

export async function readAdminSeoAlerts(
  query: ListAdminSeoAlertsData["query"],
) {
  const result = await executeCoreOperation(
    createCoreGeneratedClient,
    (client) => listAdminSeoAlerts({ client, query, cache: "no-store" }),
    "Failed to load SEO audit alerts",
  );
  return result.data;
}

export async function readAdminSeoActionImpact(
  query: ListAdminSeoActionImpactData["query"],
) {
  const result = await executeCoreOperation(
    createCoreGeneratedClient,
    (client) => listAdminSeoActionImpact({ client, query, cache: "no-store" }),
    "Failed to load the impact of SEO actions",
  );
  return result.data;
}

export type SeoAlertHandledBody = NonNullable<
  MarkAdminSeoAlertHandledData["body"]
>;

/** Marks the runs and reasons the admin saw as handled. A newer run or reason opens the alert again. */
export async function markSeoAlertHandled(
  id: string,
  body: SeoAlertHandledBody,
) {
  await executeCoreOperation(
    createCoreGeneratedClient,
    (client) => markAdminSeoAlertHandled({ client, path: { id }, body }),
    "Failed to mark the SEO audit alert as handled",
  );
}

/** Deletes only the handling the admin saw (`seenAt`); Core answers 409 when it changed. */
export async function reopenSeoAlert(id: string, seenAt: Date) {
  await executeCoreOperation(
    createCoreGeneratedClient,
    (client) =>
      reopenAdminSeoAlert({ client, path: { id }, query: { seenAt } }),
    "Failed to reopen the SEO audit alert",
  );
}

export async function readAdminSeoAuditTimeline(id: string) {
  const result = await executeCoreOperation(
    createCoreGeneratedClient,
    (client) =>
      getAdminSeoAuditTimeline({ client, path: { id }, cache: "no-store" }),
    "Failed to load the SEO audit timeline",
  );
  return result.data;
}

export async function readAdminSeoAuditStep(
  id: string,
  index: number,
  offset = 0,
) {
  const result = await executeCoreOperation(
    createCoreGeneratedClient,
    (client) =>
      getAdminSeoAuditStep({
        client,
        path: { id, index },
        cache: "no-store",
        headers: { "x-seo-step-offset": String(offset) },
      }),
    "Failed to download the SEO audit step",
  );
  return result.data;
}
