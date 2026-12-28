import { z } from "@hono/zod-openapi";
import { SEO_FULL_AUDIT_MAX_PAGES } from "@sokosumi/utils";

import { badRequest } from "@/helpers/error";
import { seoUrlSchema } from "@/schemas/project-seo.schema";
import { seoSeveritySchema } from "@/schemas/seo-analysis-enums.schema";
import { seoDeviceSchema } from "@/schemas/seo-audit-coverage.schema";
import type { PublicSeoPayload } from "./project-seo-report";

const text = z.string().max(20_000);
const distinct = <T>(values: T[]) => new Set(values).size === values.length;
const siteEvidence = z.object({
  snapshotId: text,
  selection: z.object({
    pages: z
      .array(z.object({ n: z.number().int().positive(), url: seoUrlSchema }))
      .max(SEO_FULL_AUDIT_MAX_PAGES),
  }),
  siteFindings: z
    .array(
      z.object({
        id: text,
        row: text,
        name: text,
        level: seoSeveritySchema,
        devices: z.array(seoDeviceSchema).max(2).refine(distinct),
        pageDevices: z
          .array(
            z.object({
              n: z.number().int().positive(),
              devices: z.array(seoDeviceSchema).min(1).max(2).refine(distinct),
            }),
          )
          .max(SEO_FULL_AUDIT_MAX_PAGES)
          .optional()
          .catch([]),
        evidence: z.array(text).max(100),
        pages: z
          .array(z.number().int().positive())
          .max(SEO_FULL_AUDIT_MAX_PAGES)
          .refine(distinct),
        findings: z.array(text).max(5000),
      }),
    )
    .max(5000),
});

/** Compare pages from a validated site report without fragment or URL spelling differences. */
export function auditedSeoPageKey(value: string) {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

/** Page findings already include merged site findings. Only checks performed across pages need extra rows. */
export function publicSiteFindings(
  raw: unknown,
  pageUrls: string[],
  observedAt: string,
): { findings: PublicSeoPayload["findings"]; notes: string[] } {
  if (!raw || typeof raw !== "object" || !("siteFindings" in raw))
    return { findings: [], notes: [] };
  const parsed = siteEvidence.safeParse(raw);
  if (!parsed.success)
    throw badRequest("The site findings or their page references are invalid");
  const data = parsed.data;
  const allowed = new Set(pageUrls.map(auditedSeoPageKey));
  const pages = new Map(data.selection.pages.map((page) => [page.n, page.url]));
  if (
    pages.size !== data.selection.pages.length ||
    !distinct(data.siteFindings.map((finding) => finding.id))
  )
    throw badRequest("The site findings contain duplicate identities");
  const notes: string[] = [];
  const findings = data.siteFindings.flatMap((finding) => {
    // Validate references even for merged findings, before leaving their existing page rows alone.
    const urls = finding.pages.map((n) => {
      const url = pages.get(n);
      if (!url || !allowed.has(auditedSeoPageKey(url)))
        throw badRequest("The site finding names an unaudited page");
      return { n, url };
    });
    if (finding.findings.length) return [];
    // The worker uses an empty page list for site-wide checks such as lost link equity.
    // Anchor their display to the Audit's first page and explicitly retain their actual scope in the notes.
    const targets: Array<{ n: number | "site"; url: string }> = urls.length
      ? urls
      : [{ n: "site", url: pageUrls[0]! }];
    if (!urls.length)
      notes.push(
        `Site-wide finding ${finding.id} is shown under ${pageUrls[0]}; the worker assigned no audited page.`,
      );
    // Site totals include unnumbered speed samples. Never multiply a union
    // of affected devices by every page in the finding.
    const pairs = finding.pageDevices;
    const validPairs =
      pairs &&
      pairs.length === urls.length &&
      distinct(pairs.map((pair) => pair.n)) &&
      pairs.every(
        (pair) =>
          finding.pages.includes(pair.n) &&
          pair.devices.every((device) => finding.devices.includes(device)),
      );
    const aggregate = finding.row === "EX-15" || finding.row === "K-13";
    const devicesFor = (n: number | "site") => {
      if (aggregate && n === "site") return [null];
      if (pairs && typeof n === "number") {
        if (!validPairs) return [null];
        return pairs.find((pair) => pair.n === n)?.devices ?? [null];
      }
      if (aggregate && finding.devices.length > 1) return [null];
      return finding.devices.length ? finding.devices : [null];
    };
    return targets.flatMap(({ n, url }) => {
      return devicesFor(n).map((device) => ({
        id: `site:${finding.id}:${n}:${device}`,
        rowId: finding.row,
        pageUrl: url,
        device,
        title: finding.name,
        severity: finding.level,
        evidence: finding.evidence,
        observedAt,
        sourceRef: `${data.snapshotId}:${finding.id}`,
      }));
    });
  });
  return { findings, notes };
}
