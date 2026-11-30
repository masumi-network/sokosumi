import type { ProjectSeoWorkspace } from "@/schemas/project-seo.schema";
import { normalizeSeoUrl, sha256 } from "./project-seo-store";

type FingerprintFinding = Pick<
  ProjectSeoWorkspace["findings"][number],
  | "rowId"
  | "pageUrl"
  | "relatedPageUrl"
  | "device"
  | "severity"
  | "evidence"
  | "title"
  | "suggestedFix"
>;

/**
 * Names one finding independent of the check that reported it: the rule, the page, the device and
 * the evidence. A later check of the same audit that reports the same finding gets the same
 * fingerprint. Changed evidence, severity or page gives a new one.
 */
export function seoFindingFingerprint(
  finding: FingerprintFinding,
  report:
    | Pick<
        ProjectSeoWorkspace["observations"][number],
        "kind" | "source" | "countryCode" | "languageCode" | "rulebookVersion"
      >
    | undefined,
) {
  if (
    !report?.countryCode ||
    !report.languageCode ||
    !report.rulebookVersion ||
    !finding.evidence.some((line) => line.trim().length > 0)
  )
    return;
  return sha256(
    JSON.stringify([
      report.kind,
      report.source,
      report.countryCode,
      report.languageCode,
      report.rulebookVersion,
      finding.rowId,
      finding.title,
      finding.suggestedFix ?? null,
      normalizeSeoUrl(finding.pageUrl),
      finding.relatedPageUrl ? normalizeSeoUrl(finding.relatedPageUrl) : null,
      finding.device,
      finding.severity,
      [...finding.evidence].sort(),
    ]),
  );
}
