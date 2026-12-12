import { createTranslator, type Messages } from "next-intl";
import { expect, it } from "vitest";
import type { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { seoStrategyRows } from "./seo-places-model";
import { seoReviewDismissals } from "./seo-review-dismissals";
import {
  seoTestObservation,
  seoTestStrategy,
  seoTestWorkspace,
} from "./seo-test-fixture";
import {
  seoDismissedEvidence,
  seoWorklistEvidence,
} from "./seo-worklist-evidence";

const t: ReturnType<typeof useSeoResultTranslations<"App.Seo">> =
  createTranslator<Messages, "App.Seo">({
    locale: "en",
    messages,
    namespace: "App.Seo",
  });
it("prioritizes slow mobile lab paint once, including when a saved device-specific action covers it", () => {
  const data = seoTestWorkspace(),
    pageUrl = data.pages[0].url,
    audit = seoTestObservation(data);
  const lab = {
    status: "measured" as const,
    median: { lcp: 7350, cls: 0, tbt: 18, fcp: 1200, si: 2680 },
    lighthouse: "13.6.0",
    ok: 1,
    runs: 1,
    pageSpeed: { scores: { performance: 76 }, insights: [] },
  };
  data.observations = [
    {
      ...audit,
      kind: "audit_full",
      pageSpeed: [
        {
          device: "mobile",
          pageUrl,
          testedUrl: pageUrl,
          lab,
          field: { status: "not_checked" },
        },
        {
          device: "desktop",
          pageUrl,
          testedUrl: pageUrl,
          lab: { ...lab, median: { ...lab.median, lcp: 360 } },
          field: { status: "not_checked" },
        },
      ],
    },
  ];
  expect(seoWorklistEvidence(data, undefined, [], t)).toMatchObject([
    { bucket: "suggestions", title: "Retest mobile loading", url: pageUrl },
  ]);
  data.observations[0].checklistBreakdown = {
    passed: 0,
    flagged: 0,
    research: [],
    gaps: [
      {
        pageUrl,
        device: "mobile",
        rowId: "EX-01",
        reason:
          "Chrome UX Report field data was not collected by this public audit.",
      },
    ],
  };
  const [mobile, ...others] = seoWorklistEvidence(data, undefined, [], t);
  expect(others).toHaveLength(0);
  expect(mobile).toMatchObject({ bucket: "high", url: pageUrl });
  expect(mobile.title.toLowerCase()).toContain("mobile");
  expect(mobile.facts.join(" ")).toMatch(/7.35 s.*Rerun the same Mobile test/);
  const finding = {
    id: "paint",
    observationId: audit.id,
    pageUrl,
    rowId: "EX-14",
    device: "mobile" as const,
    severity: "minor" as const,
    evidence: [],
    title: "Slow lab paint",
    sourceRef: "psi",
    observedAt: audit.observedAt,
  };
  const action = {
    id: "speed",
    observationId: audit.id,
    pageUrl,
    findingIds: [finding.id],
    kind: "fix" as const,
    title: "Reduce mobile LCP",
    why: "Slow paint",
    effort: "medium" as const,
    expectedEffect: "Faster paint",
    edit: null,
    taskId: null,
    status: "recommended" as const,
    evidence: [],
  };
  data.findings = [finding];
  expect(seoWorklistEvidence(data, undefined, [action], t)).toHaveLength(0);
  data.findings = [{ ...finding, device: "desktop" }];
  expect(seoWorklistEvidence(data, undefined, [action], t)).toHaveLength(1);
});

it("joins a home page measurement to rows that name the page without its root slash", () => {
  const data = seoTestWorkspace(),
    audit = seoTestObservation(data);
  const pageUrl = "https://example.test/",
    bare = "https://example.test";
  const skip =
    "Chrome UX Report field data was not collected by this public audit.";
  const gap = {
    pageUrl: bare,
    device: "mobile" as const,
    rowId: "EX-01",
    reason: skip,
  };
  const breakdown = (gaps: (typeof gap)[]) => ({
    passed: 0,
    flagged: 0,
    research: [],
    gaps,
  });
  data.observations = [
    {
      ...audit,
      kind: "audit_full",
      pageSpeed: [
        {
          device: "mobile",
          pageUrl,
          testedUrl: pageUrl,
          lab: {
            status: "measured",
            median: { lcp: 7350, cls: 0, tbt: 18, fcp: 1200, si: 2680 },
            lighthouse: "13.6.0",
            ok: 1,
            runs: 1,
            pageSpeed: { scores: { performance: 76 }, insights: [] },
          },
          field: { status: "not_checked" },
        },
      ],
      checklistBreakdown: breakdown([gap]),
    } as (typeof data.observations)[number],
  ];
  const finding = {
    id: "paint",
    observationId: audit.id,
    pageUrl: bare,
    rowId: "EX-14",
    device: "mobile" as const,
    severity: "minor" as const,
    evidence: [skip],
    title: "Slow lab paint",
    sourceRef: "psi",
    observedAt: audit.observedAt,
  };
  const rows = (saved: Parameters<typeof seoWorklistEvidence>[2] = []) =>
    seoWorklistEvidence(data, undefined, saved, t);
  // The checklist gap confirms the paint action; the row shows the measured URL.
  const [paint] = rows();
  expect(paint).toMatchObject({ bucket: "high", url: pageUrl });
  expect(rows()).toHaveLength(1);
  // The finding confirms it too, with no gap.
  data.observations[0].checklistBreakdown = breakdown([]);
  expect(rows()).toMatchObject([{ bucket: "suggestions" }]);
  data.findings = [finding];
  expect(rows()).toMatchObject([{ bucket: "high" }]);
  const action = {
    id: "speed",
    observationId: audit.id,
    pageUrl: bare,
    findingIds: [finding.id],
    kind: "fix" as const,
    title: "Reduce mobile LCP",
    why: "Slow paint",
    effort: "medium" as const,
    expectedEffect: "Faster paint",
    edit: null,
    taskId: null,
    status: "recommended" as const,
    evidence: [],
  };
  // A saved action that cites the finding covers the row.
  expect(rows([action])).toHaveLength(0);
  // A saved action with the row's title is the same action.
  expect(
    rows([{ ...action, findingIds: [], title: paint!.title }]),
  ).toHaveLength(0);
  // A page the audit could not reach gets no speed action.
  data.findings = [{ ...finding, id: "access", rowId: "AC-01", evidence: [] }];
  data.observations[0].checklistBreakdown = breakdown([gap]);
  expect(rows()).toHaveLength(0);
});

it("names each recommendation as Core does, and moves a dismissed one from the lists to the fold", () => {
  const data = seoTestWorkspace(),
    audit = seoTestObservation(data);
  const pageUrl = data.pages[0].url;
  data.observations = [
    {
      ...audit,
      kind: "audit_full",
      sourceTaskId: "task-1",
      pageSpeed: [
        {
          device: "mobile",
          pageUrl,
          testedUrl: pageUrl,
          lab: {
            status: "measured",
            median: { lcp: 7350, cls: 0, tbt: 18, fcp: 1200, si: 2680 },
            lighthouse: "13.6.0",
            ok: 1,
            runs: 1,
            pageSpeed: { scores: { performance: 76 }, insights: [] },
          },
          field: { status: "not_checked" },
        },
      ],
    },
  ];
  data.auditSearchConsole = [
    {
      taskId: "task-1",
      observationId: "search-observation",
      propertyId: "sc-domain:example.com",
      from: new Date("2026-01-01T00:00:00Z"),
      to: new Date("2026-01-03T00:00:00Z"),
      pageUrls: [pageUrl],
      measuredPages: [],
      coverage: "complete",
      clicks: 1,
      impressions: 2,
      ctr: 0.5,
      averagePosition: 3,
      opportunities: [],
      previous: null,
      queries: { rows: [], truncated: false },
      discovery: {
        checkedAt: new Date("2026-01-03T00:00:00Z"),
        status: "available",
        sitemaps: [],
        inspections: [],
        changes: [],
        publicSitemaps: [],
        actions: [
          {
            url: "https://example.com/sitemap.xml",
            action: "Submit the sitemap",
            evidence: "Not submitted.",
          },
        ],
      },
      pageDiscovery: {
        recent: {
          from: new Date("2026-01-01T00:00:00Z"),
          to: new Date("2026-01-02T00:00:00Z"),
        },
        previous: {
          from: new Date("2025-12-30T00:00:00Z"),
          to: new Date("2025-12-31T00:00:00Z"),
        },
        limited: false,
        pages: [
          {
            pageUrl,
            reason: "lowCtr",
            totals: { clicks: 1, impressions: 2 },
            recent: { clicks: 1, impressions: 2 },
            previous: { clicks: 1, impressions: 2 },
            query: null,
            suggestion: "Rewrite the title",
          },
        ],
      },
    },
  ];
  data.siteEvidence = {
    taskId: "task-2",
    observationId: "site-observation",
    auditPageUrl: pageUrl,
    observedAt: audit.observedAt,
    sampledPages: [pageUrl],
    complete: true,
    targets: [
      {
        targetUrl: "https://example.com/gone",
        donorUrls: [],
        contentDonorUrls: [],
        sitemapUrls: [],
        status: "fix_link",
        action: "Fix the link",
        httpStatus: 404,
      },
      {
        targetUrl: "https://example.com/ok",
        donorUrls: [],
        contentDonorUrls: [],
        sitemapUrls: [],
        status: "observed",
        action: "Nothing to do",
      },
    ],
  };
  data.strategy = {
    ...seoTestStrategy(),
    observationId: "strategy-observation",
    actions: [
      {
        kind: "promote",
        title: "Post in the community",
        why: "Threads ask for it.",
        expectedEffect: "Links.",
        effort: "low",
        limit: null,
        place: {
          name: "Reddit",
          url: "https://reddit.com/r/battery",
          form: "post",
        },
        targets: [
          {
            url: "https://reddit.com/r/battery/t1",
            title: "A thread",
            type: "forum",
            serps: 3,
            state: "not mentioned",
          },
        ],
      },
      {
        kind: "get listed",
        title: "Ask to be added to these lists",
        why: "Lists exist.",
        expectedEffect: "Listed.",
        effort: "medium",
        limit: null,
        targets: [
          {
            url: "https://lists.example/best",
            title: "Best apps",
            type: "listicle",
            serps: 2,
            state: "not mentioned",
          },
          {
            url: "https://lists.example/linked",
            title: "Linked",
            type: "listicle",
            serps: 2,
            state: "links",
          },
        ],
      },
      {
        kind: "new page",
        title: "Write a comparison page",
        why: "People search it.",
        expectedEffect: "Traffic.",
        effort: "high",
        limit: null,
        targets: [],
      },
    ],
  };
  const report = currentDiscoveryResult(data);
  const rows = seoWorklistEvidence(data, report, [], t);
  expect(rows.map((row) => row.review)).toEqual([
    {
      kind: "page_speed",
      observationId: audit.id,
      targetId: JSON.stringify([pageUrl, "mobile"]),
    },
    {
      kind: "discovery_action",
      observationId: "search-observation",
      targetId: JSON.stringify([
        "https://example.com/sitemap.xml",
        "Submit the sitemap",
      ]),
    },
    {
      kind: "property_suggestion",
      observationId: "search-observation",
      targetId: pageUrl,
    },
    {
      kind: "site_target",
      observationId: "site-observation",
      targetId: "https://example.com/gone",
    },
    // A community stands for its action as a whole; a listing page is one target of its action.
    {
      kind: "strategy_action",
      observationId: "strategy-observation",
      targetId: "2",
    },
    {
      kind: "strategy_action",
      observationId: "strategy-observation",
      targetId: "0",
    },
    {
      kind: "strategy_action",
      observationId: "strategy-observation",
      targetId: JSON.stringify([1, "https://lists.example/best"]),
    },
  ]);
  const dismissals = seoReviewDismissals({
    reviewDismissals: [
      {
        kind: "site_target",
        observationId: "site-observation",
        targetId: "https://example.com/gone",
      },
      {
        kind: "strategy_action",
        observationId: "strategy-observation",
        targetId: JSON.stringify([1, "https://lists.example/best"]),
      },
      // A dismissal of another check hides nothing here.
      {
        kind: "page_speed",
        observationId: "another-check",
        targetId: JSON.stringify([pageUrl, "mobile"]),
      },
    ],
  });
  const shown = seoWorklistEvidence(data, report, [], t, dismissals);
  expect(shown.map((row) => row.title)).toEqual(
    rows
      .filter((row) => !row.review || !dismissals.has(row.review))
      .map((row) => row.title),
  );
  expect(shown).toHaveLength(rows.length - 2);
  const dismissed = seoDismissedEvidence(data, report, [], t, dismissals);
  expect(dismissed.map((row) => row.review)).toEqual([
    {
      kind: "site_target",
      observationId: "site-observation",
      targetId: "https://example.com/gone",
    },
    {
      kind: "strategy_action",
      observationId: "strategy-observation",
      targetId: JSON.stringify([1, "https://lists.example/best"]),
    },
  ]);
  // A dismissal whose evidence a later check took away lists nothing.
  data.siteEvidence = undefined;
  expect(
    seoDismissedEvidence(data, report, [], t, dismissals).map(
      (row) => row.review?.kind,
    ),
  ).toEqual(["strategy_action"]);
  // The step that counts the strategy rows counts the ones left.
  expect(seoStrategyRows(data.strategy, dismissals.has)).toMatchObject({
    count: 2,
    places: false,
  });
  expect(seoStrategyRows(data.strategy)).toMatchObject({
    count: 3,
    places: false,
  });
});

it("omits promotion places from active and dismissed evidence when includePlaces is false", () => {
  const data = seoTestWorkspace();
  data.strategy = {
    ...seoTestStrategy(),
    observationId: "strategy-observation",
    actions: [
      {
        kind: "promote",
        title: "Post in r/macapps",
        why: "Threads ask for it.",
        expectedEffect: "Links.",
        effort: "low",
        limit: null,
        place: {
          name: "r/macapps",
          url: "https://www.reddit.com/r/macapps/",
          form: "post",
        },
        targets: [],
      },
      {
        kind: "get listed",
        title: "Ask to be added to lists",
        why: "Lists exist.",
        expectedEffect: "Listed.",
        effort: "medium",
        limit: null,
        targets: [
          {
            url: "https://lists.example/best",
            title: "Best Mac apps",
            type: "listicle",
            serps: 2,
            state: "not mentioned",
          },
        ],
      },
      {
        kind: "new page",
        title: "Write a comparison page",
        why: "People search it.",
        expectedEffect: "Traffic.",
        effort: "high",
        limit: null,
        targets: [],
      },
    ],
  };
  const dismissals = seoReviewDismissals({
    reviewDismissals: [
      {
        kind: "strategy_action",
        observationId: "strategy-observation",
        targetId: JSON.stringify([1, "https://lists.example/best"]),
      },
      {
        kind: "strategy_action",
        observationId: "strategy-observation",
        targetId: "2",
      },
    ],
  });
  // Default (includePlaces: true) returns both places and non-place strategy actions.
  expect(
    seoWorklistEvidence(data, undefined, [], t).map((row) => row.title),
  ).toEqual([
    "Write a comparison page",
    "Post in r/macapps",
    "Ask lists.example to list the product",
  ]);
  // With includePlaces: false, places are owned by Promotion and excluded from Fixes worklist.
  expect(
    seoWorklistEvidence(data, undefined, [], t, undefined, {
      includePlaces: false,
    }).map((row) => row.title),
  ).toEqual(["Write a comparison page"]);
  expect(
    seoDismissedEvidence(data, undefined, [], t, dismissals, {
      includePlaces: false,
    }).map((row) => row.title),
  ).toEqual(["Write a comparison page"]);
});

it("plans slow lab paint from the SEO bot's recommendation, and keeps the cited-finding dedupe", () => {
  const data = seoTestWorkspace(),
    pageUrl = data.pages[0].url,
    audit = seoTestObservation(data);
  const verdict = {
    verdict: "over" as const,
    source: "lab" as const,
    vitals: [],
    over: ["lcp" as const],
    worst: "poor" as const,
    trend: {},
  };
  // Real visitors are measured, so the legacy rules would plan nothing for this device.
  const measurement = {
    device: "mobile" as const,
    pageUrl,
    testedUrl: pageUrl,
    lab: {
      status: "measured" as const,
      median: { lcp: 7350, cls: 0, tbt: 18, fcp: 1200, si: 2680 },
      lighthouse: "13.6.0",
      ok: 1,
      runs: 1,
    },
    field: {
      status: "measured" as const,
      level: "url" as const,
      url: pageUrl,
      p75: { lcp: 3000, cls: 0, fcp: null, inp: null, ttfb: null },
      period: null,
    },
  };
  data.observations = [
    { ...audit, kind: "audit_full", pageSpeed: [measurement] },
  ];
  expect(seoWorklistEvidence(data, undefined, [], t)).toHaveLength(0);
  data.observations[0].pageSpeed = [
    {
      ...measurement,
      verdict,
      recommendation: {
        action: "fixLcp",
        priority: "low",
        labLcpMs: 6200,
        insight: null,
      },
    },
  ];
  const [row, ...others] = seoWorklistEvidence(data, undefined, [], t);
  expect(others).toHaveLength(0);
  expect(row).toMatchObject({ bucket: "low", url: pageUrl });
  expect(row.title.toLowerCase()).toContain("mobile");
  expect(row.facts[0]).toContain("6.2 s");
  expect(row.facts[1]).toBe(t("planning.trace"));
  // A verdict without a recommendation is the bot's word that there is none.
  data.observations[0].pageSpeed = [
    { ...measurement, field: { status: "not_checked" }, verdict },
  ];
  expect(seoWorklistEvidence(data, undefined, [], t)).toHaveLength(0);
  data.observations[0].pageSpeed = [
    {
      ...measurement,
      verdict,
      recommendation: {
        action: "retest",
        priority: "suggestion",
        labLcpMs: 6200,
        insight: { detail: "Render delay", action: "Inline the hero" },
      },
    },
  ];
  expect(seoWorklistEvidence(data, undefined, [], t)).toMatchObject([
    {
      bucket: "suggestions",
      title: "Retest mobile loading",
      facts: [
        expect.any(String),
        "Render delay",
        "Inline the hero",
        expect.any(String),
      ],
    },
  ]);
  const finding = {
    id: "paint",
    observationId: audit.id,
    pageUrl,
    rowId: "EX-14",
    device: "mobile" as const,
    severity: "minor" as const,
    evidence: [],
    title: "Slow lab paint",
    sourceRef: "psi",
    observedAt: audit.observedAt,
  };
  data.findings = [finding];
  const action = {
    id: "speed",
    observationId: audit.id,
    pageUrl,
    findingIds: [finding.id],
    kind: "fix" as const,
    title: "Reduce mobile LCP",
    why: "Slow paint",
    effort: "medium" as const,
    expectedEffect: "Faster paint",
    edit: null,
    taskId: null,
    status: "recommended" as const,
    evidence: [],
  };
  expect(seoWorklistEvidence(data, undefined, [action], t)).toHaveLength(0);
});
