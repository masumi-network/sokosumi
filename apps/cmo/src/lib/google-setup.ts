import type { CmoMeasurement } from "@sokosumi/core-client";

export const GOOGLE_SOURCES = [
  "google_analytics",
  "google_search_console",
] as const satisfies readonly CmoMeasurement["provider"][];
export type GoogleSource = (typeof GOOGLE_SOURCES)[number];

export function missingGoogleSources(sources: CmoMeasurement[]) {
  return GOOGLE_SOURCES.filter((id) =>
    sources.some(
      (source) =>
        source.provider === id &&
        !source.readOnly &&
        source.status !== "connected",
    ),
  );
}

export function selectedGoogleSources(form: FormData) {
  const values = form.getAll("setupGoogle");
  return GOOGLE_SOURCES.filter((provider) => values.includes(provider));
}

/** The two approvals belong to one browser and one Project. */
export function googlePairCookie(projectId: string) {
  return `cmo-google-pair-${encodeURIComponent(projectId)}`;
}

export type AuditChoice = "search_console" | "both";
/** Connect Google also covers this site's audits when Search Console is available. */
export function googleAuditScope(
  selected: readonly GoogleSource[],
  sources: CmoMeasurement[] = [],
): AuditChoice | undefined {
  const includes = (provider: GoogleSource) =>
    selected.includes(provider) ||
    sources.some(
      (s) => s.provider === provider && s.status === "connected" && !s.readOnly,
    );
  if (!includes("google_search_console")) return;
  return includes("google_analytics") ? "both" : "search_console";
}
