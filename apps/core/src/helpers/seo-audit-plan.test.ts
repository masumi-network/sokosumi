import { describe, expect, it } from "vitest";
import { SEO_AUDIT_PLAN_LIMITS } from "@/schemas/seo-audit-plan.schema";
import {
  focusedReport,
  legacyReport,
  SEO_TEST_PAGE,
  SEO_TEST_SECOND_PAGE,
} from "@/test-fixtures/project-seo";
import {
  parsePublicSeoArtifact,
  publicSeoPayloadSchema,
} from "./project-seo-report";
import { readAuditPlan, scopedAuditPlan } from "./seo-audit-plan";
import { scopedReportEvidence } from "./seo-report-plan";

/** seo-bot caps the strategy at 700 characters since plan packet v15 (agent/lib/strategy-plan.ts). */
const SEO_WORKER_STRATEGY_MAX = 700;
const step = (over: Record<string, unknown> = {}) => ({
  pageUrl: SEO_TEST_PAGE,
  kind: "fix",
  action: "Add a title to the page",
  why: "The page has no title, so a search result shows its address.",
  nextCheck: "The next audit reads a title on the page.",
  ...over,
});
const workerPlan = (over: Record<string, unknown> = {}) => ({
  ...step({
    order: "Search engines read the title first.",
    links: [{ pageUrl: SEO_TEST_PAGE, findings: ["finding"] }],
  }),
  summary: "The audit found one issue on the page.",
  strategy: "Name the page before any other work.",
  nextSteps: [step({ action: "Check the result", pageUrl: undefined })],
  alternative: { option: "Rewrite the page", whyNot: "It costs more." },
  revisit: "A title that search engines replace.",
  source: "anthropic/claude-opus-5.5",
  ...over,
});
const page = (plan: unknown) => ({ ...legacyReport(), recommendedPlan: plan });
const read = (raw: unknown) => readAuditPlan(raw, parsePublicSeoArtifact(raw));
/** A site audit of two pages. Each page holds the finding "finding" and the action 1 that cites it. */
const site = (plan: unknown) => ({
  kind: "site",
  rulebookVersion: "test-rulebook",
  pages: [
    legacyReport(),
    { ...legacyReport(), request: { url: SEO_TEST_SECOND_PAGE } },
  ],
  selection: {
    pages: [
      { n: 1, url: SEO_TEST_PAGE, role: "start" },
      { n: 2, url: SEO_TEST_SECOND_PAGE, role: "feature" },
    ],
    skipped: [],
    picked: [],
  },
  recommendedPlan: plan,
});

describe("the SEO worker's audit plan", () => {
  it("preserves agent priorities without treating missing or invalid ratings as low", () => {
    const plan = read(
      page(
        workerPlan({
          priority: "medium",
          nextSteps: [
            step({ priority: "uncertain" }),
            step({ priority: "almost high" }),
            step(),
          ],
        }),
      ),
    );
    expect(plan?.steps.map((row) => row.priority)).toEqual([
      "medium",
      "uncertain",
      undefined,
      undefined,
    ]);
    expect(scopedAuditPlan(plan, () => true, [SEO_TEST_PAGE])).toEqual(plan);
  });

  it("keeps a strategy as long as the longest one the SEO worker writes", () => {
    const strategy = "s".repeat(SEO_WORKER_STRATEGY_MAX);
    expect(read(page(workerPlan({ strategy })))?.strategy).toBe(strategy);
  });

  it("keeps the plan of a page audit as ordered steps with the action each step cites", () => {
    expect(read(page(workerPlan()))).toStrictEqual({
      summary: "The audit found one issue on the page.",
      strategy: "Name the page before any other work.",
      alternative: { option: "Rewrite the page", whyNot: "It costs more." },
      revisit: "A title that search engines replace.",
      source: "anthropic/claude-opus-5.5",
      steps: [
        {
          kind: "fix",
          action: "Add a title to the page",
          why: "The page has no title, so a search result shows its address.",
          nextCheck: "The next audit reads a title on the page.",
          order: "Search engines read the title first.",
          pageUrl: SEO_TEST_PAGE,
          actionIds: ["1"],
        },
        {
          kind: "fix",
          action: "Check the result",
          why: "The page has no title, so a search result shows its address.",
          nextCheck: "The next audit reads a title on the page.",
          actionIds: [],
        },
      ],
    });
  });

  it("keeps the plan when one part of the brief is not readable, and leaves out only that part", () => {
    const plan = read(
      page(
        workerPlan({
          thesis: "Fix the page title first, then widen the content.",
          insights: [
            { fact: "1 of 1 pages has no title", source: "crawl" },
            { fact: "No number in this fact", source: "crawl" },
            { fact: "1", source: "crawl" },
            { fact: "2 of 3 rivals rank", source: "a rumour" },
            // The same fact with spaces around it is the same fact.
            { fact: " 1 of 1 pages has no title ", source: "crawl" },
          ],
          levers: [
            { lever: "foundations", status: "in_plan", why: "The title." },
            { lever: "authority", status: "not_now", why: "Fix first." },
            { lever: "authority", status: "in_plan", why: "Twice." },
            { lever: "speed", status: "not_now", why: "Unknown lever." },
            { lever: "content", status: "in_plan", why: "   " },
          ],
          scope: { pages: 0 },
          keywords: ["x".repeat(SEO_AUDIT_PLAN_LIMITS.phrase + 1)],
          nextSteps: [
            step({
              scope: { pages: 1, sitePages: 1, clicks: 4 },
              keywords: ["mac charge limiter"],
              // One over-long phrase drops only itself.
              queries: [
                "battery health",
                "x".repeat(SEO_AUDIT_PLAN_LIMITS.phrase + 1),
                7,
              ],
            }),
          ],
        }),
      ),
    );
    expect(plan).toMatchObject({
      thesis: "Fix the page title first, then widen the content.",
      insights: [{ fact: "1 of 1 pages has no title", source: "crawl" }],
      levers: [
        { lever: "foundations", status: "in_plan", why: "The title." },
        { lever: "authority", status: "not_now", why: "Fix first." },
      ],
    });
    expect(plan?.steps.map((row) => row.scope)).toEqual([
      undefined,
      { pages: 1, sitePages: 1, clicks: 4 },
    ]);
    expect(plan?.steps.map((row) => row.keywords)).toEqual([
      undefined,
      ["mac charge limiter"],
    ]);
    expect(plan?.steps[1]?.queries).toEqual(["battery health"]);
    expect(scopedAuditPlan(plan, () => true, [SEO_TEST_PAGE])).toEqual(plan);
  });

  it("keeps an off-site lead in its full audit scope without assigning it to a page", () => {
    const lead = workerPlan({
      kind: "offsite",
      pageUrl: undefined,
      action: "Request a listing in the directory",
      links: [],
      priority: "high",
      nextSteps: [step()],
    });
    const raw = site(lead);
    const payload = parsePublicSeoArtifact(raw);
    const plan = readAuditPlan(raw, payload);
    const full = scopedReportEvidence(
      { ...payload, plan },
      new Set([SEO_TEST_PAGE, SEO_TEST_SECOND_PAGE]),
    );
    expect(full.auditPlan?.steps[0]).toMatchObject({
      kind: "offsite",
      priority: "high",
    });
    expect(full.auditPlan?.steps[0]).not.toHaveProperty("pageUrl");
    expect(
      scopedReportEvidence({ ...payload, plan }, new Set([SEO_TEST_PAGE])),
    ).not.toHaveProperty("auditPlan");
    expect(read(page(lead))).toBeUndefined();
    expect(read(site({ ...lead, pageUrl: "broken" }))).toBeUndefined();
    expect(
      read(site({ ...lead, pageUrl: "https://external.test/" })),
    ).toBeUndefined();
  });

  it("binds a link of a site audit to the action of the cited page only", () => {
    const plan = read(
      site(
        workerPlan({
          links: [{ pageUrl: SEO_TEST_SECOND_PAGE, findings: ["finding"] }],
        }),
      ),
    );
    // Both pages hold the same finding id. The page of the link decides: "1:1" is action 1 of the second page.
    expect(plan?.steps[0]?.actionIds).toEqual(["1:1"]);
  });

  it("keeps a step without an action when no action of the page cites the findings", () => {
    const plan = read(
      page(
        workerPlan({
          links: [
            { pageUrl: SEO_TEST_PAGE, findings: ["other"] },
            { pageUrl: "https://outside.test/", findings: ["finding"] },
          ],
        }),
      ),
    );
    expect(plan?.steps[0]).toMatchObject({
      action: "Add a title to the page",
      actionIds: [],
    });
  });

  it("names one action once when two links cite it", () => {
    const link = { pageUrl: SEO_TEST_PAGE, findings: ["finding"] };
    expect(
      read(page(workerPlan({ links: [link, link] })))?.steps[0]?.actionIds,
    ).toEqual(["1"]);
  });

  it.each([
    ["no plan", undefined],
    ["a plan that is no object", "Fix the title"],
    ["a first step without a reason", workerPlan({ why: "" })],
    [
      "a first step over its length limit",
      workerPlan({ action: "a".repeat(SEO_AUDIT_PLAN_LIMITS.action + 1) }),
    ],
    [
      "a first step on a page outside the audit",
      workerPlan({ pageUrl: SEO_TEST_SECOND_PAGE }),
    ],
    ["a first step without a page", workerPlan({ pageUrl: undefined })],
  ])("leaves out %s and still reads the audit", (_name, plan) => {
    const raw = page(plan);
    const payload = parsePublicSeoArtifact(raw);
    expect(payload.actions).toHaveLength(1);
    expect(readAuditPlan(raw, payload)).toBeUndefined();
  });

  it("keeps a later step without the page when the audit does not hold that page", () => {
    const plan = read(
      page(
        workerPlan({
          nextSteps: [step({ pageUrl: SEO_TEST_SECOND_PAGE })],
        }),
      ),
    );
    expect(plan?.steps).toHaveLength(2);
    expect(plan?.steps[1]).not.toHaveProperty("pageUrl");
  });

  it("ends the plan before the first later step that is not readable", () => {
    const plan = read(
      page(
        workerPlan({
          nextSteps: [
            step({ action: "Second" }),
            step({ action: "Third", nextCheck: 7 }),
            step({ action: "Fourth" }),
          ],
        }),
      ),
    );
    expect(plan?.steps.map((row) => row.action)).toEqual([
      "Add a title to the page",
      "Second",
    ]);
  });

  it("holds at most the step limit", () => {
    const plan = read(
      page(
        workerPlan({
          nextSteps: Array.from({ length: 12 }, (_, i) =>
            step({ action: `Step ${i + 2}` }),
          ),
        }),
      ),
    );
    expect(plan?.steps).toHaveLength(SEO_AUDIT_PLAN_LIMITS.steps);
  });

  it("leaves out an optional part that is not readable and keeps the step", () => {
    const plan = read(
      page(
        workerPlan({
          order: "o".repeat(SEO_AUDIT_PLAN_LIMITS.order + 1),
          window: "next month",
          kind: "rewrite",
          summary: 5,
        }),
      ),
    );
    expect(plan).not.toHaveProperty("summary");
    expect(plan?.steps[0]).not.toHaveProperty("order");
    expect(plan?.steps[0]).not.toHaveProperty("window");
    expect(plan?.steps[0]).not.toHaveProperty("kind");
    expect(plan?.steps[0]?.actionIds).toEqual(["1"]);
  });

  it("reads no plan from a result that is no full audit", () => {
    const raw = page(workerPlan());
    const payload = { ...parsePublicSeoArtifact(raw), kind: "page_check" };
    expect(readAuditPlan(raw, payload)).toBeUndefined();
  });

  it("still refuses a report with private search data, with or without a plan", () => {
    expect(() =>
      parsePublicSeoArtifact({ ...page(workerPlan()), searchConsole: {} }),
    ).toThrow("Only public SEO evidence can be imported");
  });
});

describe("the audit plan of a view", () => {
  const raw = page(
    workerPlan({ nextSteps: [step({ pageUrl: SEO_TEST_PAGE })] }),
  );
  const stored = () => {
    const payload = parsePublicSeoArtifact(raw);
    // As the stored JSON reads back.
    return publicSeoPayloadSchema.parse(
      JSON.parse(
        JSON.stringify({ ...payload, plan: readAuditPlan(raw, payload) }),
      ),
    );
  };

  it("shows the stored plan when the view holds each page a step names", () => {
    const evidence = scopedReportEvidence(stored(), new Set([SEO_TEST_PAGE]));
    expect(evidence.auditPlan?.steps.map((row) => row.actionIds)).toEqual([
      ["1"],
      [],
    ]);
  });

  it("shows no plan when the view lacks a page of a step", () => {
    expect(
      scopedReportEvidence(stored(), new Set([SEO_TEST_SECOND_PAGE])),
    ).not.toHaveProperty("auditPlan");
  });

  it("shows no plan when the stored plan is not readable", () => {
    expect(
      scopedAuditPlan({ steps: [{ action: "Fix" }] }, () => true, [
        SEO_TEST_PAGE,
      ]),
    ).toBeUndefined();
    expect(
      scopedReportEvidence(
        { ...stored(), plan: { steps: [] } },
        new Set([SEO_TEST_PAGE]),
      ),
    ).not.toHaveProperty("auditPlan");
  });
});

describe("the plan of a focused result", () => {
  const focused = (plan: Record<string, unknown>) => ({
    ...focusedReport(),
    checks: [
      {
        id: "title-missing",
        rowId: "title",
        pageUrl: SEO_TEST_PAGE,
        device: "desktop",
        result: "fired",
        level: "major",
        analysis: "page.inspect",
        sourceRef: "snapshot",
        observedAt: "2026-11-01T12:00:00.000Z",
        evidence: ["<title> is empty"],
      },
    ],
    findings: [
      {
        id: "title-missing",
        pageUrl: SEO_TEST_PAGE,
        device: "desktop",
        rowId: "title",
        title: "The page has no title",
        severity: "major",
        evidence: ["<title> is empty"],
        sourceRef: "snapshot",
        observedAt: "2026-11-01T12:00:00.000Z",
      },
    ],
    actions: [
      {
        id: "a1",
        pageUrl: SEO_TEST_PAGE,
        findingIds: ["title-missing"],
        title: "Add a title",
        why: "Search results show the address.",
        effort: "low",
        expectedEffect: "The result names the page.",
        edit: null,
        priority: "low",
        lever: "foundations",
      },
    ],
    recommendedPlan: plan,
  });
  const lead = (over: Record<string, unknown> = {}) =>
    workerPlan({
      links: [{ pageUrl: SEO_TEST_PAGE, findings: ["title-missing"] }],
      nextSteps: [
        step({ kind: "content", lever: "content", action: "Write a guide" }),
      ],
      ...over,
    });
  const stored = (raw: unknown) => {
    const payload = parsePublicSeoArtifact(raw);
    return publicSeoPayloadSchema.parse(
      JSON.parse(
        JSON.stringify({ ...payload, plan: readAuditPlan(raw, payload) }),
      ),
    );
  };

  it("serves the SEO worker's steps in order with the worker's ratings, lead first", () => {
    const data = stored(focused(lead({ lever: "foundations" })));
    expect(data.actions[0]).toMatchObject({
      priority: "low",
      lever: "foundations",
    });
    const evidence = scopedReportEvidence(data, new Set([SEO_TEST_PAGE]));
    expect(evidence).toMatchObject({ planOrder: "worker" });
    expect(
      evidence.planCandidates?.map(({ kind, title, actionId, evidence }) => ({
        kind,
        title,
        actionId,
        evidence,
      })),
    ).toEqual([
      {
        kind: "repair",
        title: "Add a title to the page",
        actionId: "a1",
        evidence: ["<title> is empty"],
      },
      {
        kind: "content",
        title: "Write a guide",
        actionId: undefined,
        evidence: [],
      },
    ]);
  });

  it("keeps Core's candidates for a result from before the worker gave its lead a lever", () => {
    const data = stored(focused(lead()));
    expect(data.plan).toBeUndefined();
    const evidence = scopedReportEvidence(data, new Set([SEO_TEST_PAGE]));
    expect(evidence).not.toHaveProperty("planOrder");
    expect(evidence.planCandidates?.[0]).toMatchObject({ actionId: "a1" });
  });
});

describe("seasonal plan decisions", () => {
  const raw = legacyReport();
  const idea = {
    keyword: "canvas storage",
    audience: "sailboat owners",
    url: SEO_TEST_PAGE,
    asOf: "2026-11-01",
    country: raw.header.market.country,
    language: raw.header.market.language,
    pageQuote: "Cover your canvas before storing it.",
    event: null,
    action: "investigate_angle",
    limitations: ["timing_uncertain"],
    comparison: null,
    windows: [
      {
        targetPeriod: "2026-12",
        historicalPeriod: "2025-12",
        historicalVolume: 95,
        baselineMedian: 10,
      },
    ],
    demand: {
      status: "observed",
      keyword: "canvas storage",
      months: [{ year: 2025, month: 12, search_volume: 95 }],
    },
  };
  const decisions = {
    version: 1,
    queries: ["canvas storage", "winter canvas"],
    pageGap: true,
    planWindows: [{ month: "2026-12", peaks: ["2025-12"] }],
    planSignals: [
      { source: "season", peaks: ["2025-12"], evidence: "seo-bot's season." },
      { source: "trend", evidence: "seo-bot's trend." },
    ],
    planStep: {
      title: "seo-bot's step",
      reason: "seo-bot's reason",
      evidence: ["quote", "first", "second", "third"],
      nextCheck: "seo-bot's check",
      through: "2026-12-31",
      until: "2027-01-01T10:00:00.000Z",
    },
    followUpTargets: [],
  };
  const evidence = (seasonalDecisions: unknown) =>
    scopedReportEvidence(
      parsePublicSeoArtifact({
        ...raw,
        seasonalReview: { insights: [{ ...idea, seasonalDecisions }] },
      }),
      new Set([SEO_TEST_PAGE]),
    );
  const seasonal = (row: ReturnType<typeof evidence>) =>
    row.planCandidates?.filter((item) => item.season) ?? [];

  it("shows seo-bot's plan step and signals as it decided them", () => {
    const row = evidence(decisions);
    expect(seasonal(row)).toEqual([
      {
        kind: "content",
        pageUrl: SEO_TEST_PAGE,
        title: "seo-bot's step",
        reason: "seo-bot's reason",
        evidence: ["quote", "first", "second"],
        nextCheck: "seo-bot's check",
        queries: ["canvas storage", "winter canvas"],
        season: {
          country: idea.country,
          through: "2026-12-31",
          passedAt: "2027-01-01T10:00:00.000Z",
          windows: [{ month: "2026-12", peaks: ["2025-12"] }],
          pageGap: true,
        },
      },
    ]);
    expect(
      row.planSignals
        ?.filter((signal) => signal.query === idea.keyword)
        .map(({ source, evidence }) => [source, evidence]),
    ).toEqual([
      ["season", "seo-bot's season."],
      ["trend", "seo-bot's trend."],
    ]);
    // No step from seo-bot is no step, even where Core's own rule would draft one.
    expect(seasonal(evidence({ ...decisions, planStep: null }))).toEqual([]);
  });

  it("keeps the idea on Core's own rules when seo-bot's decisions cannot be read", () => {
    const [step] = seasonal(evidence({ ...decisions, version: 2 }));
    expect(step).toMatchObject({
      title: "Draft a brief for “canvas storage” for 2026-12.",
      season: { through: "2026-12-31", pageGap: false },
    });
    expect(step?.season).not.toHaveProperty("passedAt");
  });
});
