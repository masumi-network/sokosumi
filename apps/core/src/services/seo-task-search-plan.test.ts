import { describe, expect, it } from "vitest";
import { withoutApprovedSearchConsole } from "@/helpers/project-seo-public-report";
import { parsePublicSeoArtifact } from "@/helpers/project-seo-report";
import { siteStrategyReport } from "@/test-fixtures/project-seo";
import { readTaskSearchPlan } from "./seo-task-search-plan";

describe("Task Search Console strategy import", () => {
  const site = siteStrategyReport(),
    page = site.pages[0]!,
    url = page.request.url;
  const property = "sc-domain:example.test",
    plan = {
      pageUrl: url,
      action: "Expand the guide",
      why: "The guide earned eight clicks.",
      nextCheck: "Compare the next period.",
    };
  const row = {
    url,
    property,
    clicks: 8,
    impressions: 100,
    startDate: "2026-10-01",
    endDate: "2026-10-28",
  };
  const report = (evidence: (typeof row)[]) => ({
    ...site,
    pages: [{ ...page, searchConsolePlan: { evidence, plan } }],
  });
  it("keeps the Task plan out of a public import and requires evidence inside the approved property", () => {
    const raw = report([row]);
    expect(() => parsePublicSeoArtifact(raw)).toThrow(/public SEO evidence/);
    const payload = parsePublicSeoArtifact(withoutApprovedSearchConsole(raw));
    expect(JSON.stringify(payload)).not.toContain(plan.why);
    expect(readTaskSearchPlan(raw, payload, property)?.steps[0]?.action).toBe(
      plan.action,
    );
    const wrapped = { ...raw, pages: raw.pages.map((report) => ({ report })) };
    expect(
      readTaskSearchPlan(wrapped, payload, property)?.steps[0]?.action,
    ).toBe(plan.action);
    expect(readTaskSearchPlan(raw, payload, undefined)).toBeUndefined();
    for (const changed of [
      { property: "sc-domain:other.test" },
      { url: "https://example.test/unread" },
      { clicks: 101 },
      { endDate: "2026-01-01" },
    ]) {
      expect(
        readTaskSearchPlan(report([{ ...row, ...changed }]), payload, property),
      ).toBeUndefined();
    }
  });
});
