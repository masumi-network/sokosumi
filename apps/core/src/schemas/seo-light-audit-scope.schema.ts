export const SEO_LIGHT_AUDIT_SCOPE_MESSAGE =
  "Light audits check owned pages and backlinks, with no keywords or competitors";

export function hasValidSeoLightAuditScope(input: {
  kind: string;
  lightAudit?: true;
  analyses?: string[];
  keywords: string[];
  competitorUrls: string[];
}): boolean {
  return (
    !input.lightAudit ||
    (input.kind === "audit_lite" &&
      input.analyses?.length === 2 &&
      input.analyses.includes("page.inspect") &&
      input.analyses.includes("links.refresh") &&
      input.keywords.length === 0 &&
      input.competitorUrls.length === 0)
  );
}
