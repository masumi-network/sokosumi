import { describe, expect, it } from "vitest";
import { withoutApprovedSearchConsole } from "@/helpers/project-seo-public-report";
import { parsePublicSeoArtifact } from "@/helpers/project-seo-report";
import { siteStrategyReport } from "@/test-fixtures/project-seo";
import { readSeoTaskReport, readTaskSearchPlan } from "./seo-task-search-plan";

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

  const taskId = "task-1";
  const connectionVersion = "a".repeat(64);
  const gsc = {
    searchConsoleAccess: { propertyId: property, connectionVersion },
    pageUrls: [url],
  };
  const ga4 = {
    analyticsAccess: { propertyId: "properties/123", connectionVersion },
    pageUrls: [url],
  };

  it("keeps a mirrored or adjusted Task plan out of public evidence, even when its evidence fails validation", () => {
    for (const recommendedPlan of [
      plan,
      { ...plan, action: "Adjusted title", lever: "content" },
    ]) {
      const raw = { ...report([row]), recommendedPlan };
      const { payload, taskPlan, publicReport } = readSeoTaskReport(
        raw,
        taskId,
        gsc,
      );
      expect(taskPlan).toMatchObject({
        source: "search_console",
        plan: { steps: [plan] },
      });
      expect(payload.plan).toBeUndefined();
      expect(publicReport).not.toHaveProperty("recommendedPlan");
      expect(() => readSeoTaskReport(raw, taskId, ga4)).toThrow(
        /public SEO evidence/,
      );
      const invalid = readSeoTaskReport(
        { ...report([{ ...row, clicks: 101 }]), recommendedPlan },
        taskId,
        gsc,
      );
      expect(invalid.taskPlan).toBeUndefined();
      expect(invalid.payload.plan).toBeUndefined();
    }
  });

  it("retains an independent public plan beside the Task strategy", () => {
    const recommendedPlan = {
      ...plan,
      action: "Add a title",
      why: "The title is missing.",
    };
    const { taskPlan, payload } = readSeoTaskReport(
      { ...report([row]), recommendedPlan },
      taskId,
      gsc,
    );
    expect(taskPlan?.plan.steps[0]?.why).toBe(plan.why);
    expect(payload.plan).toMatchObject({ steps: [recommendedPlan] });
    expect(
      readSeoTaskReport({ ...site, recommendedPlan }, taskId, ga4).payload.plan,
    ).toEqual(payload.plan);
  });

  it("only imports an Analytics plan for its approved Task and never in public evidence", () => {
    const recommendedPlan = {
      ...plan,
      why: "The landing path received 12 sessions.",
    };
    const raw = { ...site, taskAnalyticsPlan: taskId, recommendedPlan };
    expect(() => parsePublicSeoArtifact(raw)).toThrow(/public SEO evidence/);
    const { taskPlan, publicReport, payload } = readSeoTaskReport(
      raw,
      taskId,
      ga4,
    );
    expect(taskPlan).toMatchObject({
      source: "ga4",
      plan: { steps: [recommendedPlan] },
    });
    expect(publicReport).not.toHaveProperty("taskAnalyticsPlan");
    expect(publicReport).not.toHaveProperty("recommendedPlan");
    expect(payload.plan).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain(recommendedPlan.why);
    for (const grant of [
      undefined,
      gsc,
      { analyticsAccess: { propertyId: property, connectionVersion } },
      { analyticsAccess: { propertyId: "properties/123" } },
    ]) {
      expect(() => readSeoTaskReport(raw, taskId, grant)).toThrow(
        /Analytics plan/,
      );
    }
    for (const taskAnalyticsPlan of [null, "", "other"]) {
      expect(() =>
        readSeoTaskReport({ ...raw, taskAnalyticsPlan }, taskId, ga4),
      ).toThrow(/Analytics plan/);
    }
    const offsite = readSeoTaskReport(
      {
        ...raw,
        recommendedPlan: { ...recommendedPlan, pageUrl: "https://other.test/" },
      },
      taskId,
      ga4,
    );
    expect(offsite.taskPlan).toBeUndefined();
    expect(offsite.payload.plan).toBeUndefined();
  });
});
