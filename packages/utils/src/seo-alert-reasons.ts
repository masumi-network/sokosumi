/** SEO alert reasons that make a run critical. Core ranks alerts by them; the admin page marks them. */
export const SEO_ALERT_CRITICAL_REASONS: readonly string[] = [
  "priceUnverified",
  "workerFailed",
  "auditFailed",
  "reportRejected",
  "reportMissing",
];
