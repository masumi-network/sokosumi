import type { SeoAuditSummary } from "@sokosumi/core-client";
import { SEO_CHECK_STALE_MS } from "./seo-setup-model";

/** Core's largest Audit list page. */
export const SEO_AUDIT_LIST_PAGE_MAX = 100;

export type SeoAuditLastCheck = NonNullable<SeoAuditSummary["lastCheck"]>;
export type SeoAuditCheckState =
  | "queued"
  | "running"
  | "failed"
  | "late"
  | "finished";

/**
 * What the audit list says about an audit's newest check. A check still open after the longest check could run is
 * late: its Task can still hold the slot, so the Audit can block a new check, and the list cannot tell it from a
 * check that never ends.
 */
export function seoAuditCheckState(
  check: SeoAuditLastCheck,
  now: Date,
): SeoAuditCheckState {
  if (check.status === "completed") return "finished";
  if (check.status === "failed") return "failed";
  if (now.getTime() - new Date(check.createdAt).getTime() >= SEO_CHECK_STALE_MS)
    return "late";
  // Core says "requested" until the agent's Task starts.
  return check.status === "requested" ? "queued" : "running";
}

/** How often the Audit list reads again while a check is open. */
export const SEO_AUDIT_LIST_REFRESH_MS = 15_000;

/**
 * When the Audit list reads again: only while an Audit's newest check is still open. A late check keeps the reads
 * going, as the Audit page does while the check blocks a new one, so the list shows its end.
 */
export function seoAuditListRefetchMs(
  audits: Pick<SeoAuditSummary, "lastCheck">[],
  now: Date,
): number | false {
  return audits.some(
    ({ lastCheck }) =>
      lastCheck &&
      ["queued", "running", "late"].includes(
        seoAuditCheckState(lastCheck, now),
      ),
  )
    ? SEO_AUDIT_LIST_REFRESH_MS
    : false;
}
