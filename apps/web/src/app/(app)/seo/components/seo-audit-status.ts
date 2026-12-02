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

/**
 * What the audit list says about an Audit: its newest check, unless another of its checks holds the check slot. Then
 * the newest check is closed (or there is none yet) and the Audit still runs a check: a late newest check stays
 * late, because it can be the check that holds the slot. A check that holds the slot and waits for the reader (a
 * rejected report, or a Task that waits for its owner) comes first: only the reader moves it on.
 */
export function seoAuditRowState(
  audit: Pick<
    SeoAuditSummary,
    "lastCheck" | "hasActiveCheck" | "activeCheckNeedsAttention"
  >,
  now: Date,
): SeoAuditCheckState | "attention" | null {
  if (audit.activeCheckNeedsAttention) return "attention";
  const state = audit.lastCheck
    ? seoAuditCheckState(audit.lastCheck, now)
    : null;
  if (
    audit.hasActiveCheck &&
    (!state || state === "finished" || state === "failed")
  )
    return "running";
  return state;
}

/** How often the Audit list reads again while a check is open. */
export const SEO_AUDIT_LIST_REFRESH_MS = 15_000;

/**
 * When the Audit list reads again: while an Audit holds a check slot, also through a sibling of its newest check, or
 * while its newest check is open and younger than the longest check. A late check alone does not keep the reads
 * going: Core frees the slot when its Task ends, and a Task that ended without a result never ends the check.
 */
export function seoAuditListRefetchMs(
  audits: Pick<SeoAuditSummary, "lastCheck" | "hasActiveCheck">[],
  now: Date,
): number | false {
  return audits.some(
    ({ lastCheck, hasActiveCheck }) =>
      hasActiveCheck ||
      (lastCheck &&
        ["queued", "running"].includes(seoAuditCheckState(lastCheck, now))),
  )
    ? SEO_AUDIT_LIST_REFRESH_MS
    : false;
}
