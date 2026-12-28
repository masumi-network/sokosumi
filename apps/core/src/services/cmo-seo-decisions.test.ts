import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import { auditSeeds } from "./cmo-seo-briefing";
import { chooseDecisions, searchPlan } from "./cmo-seo-decisions";
import { articleMatches } from "./cmo-seo-landing-page-live.service";
import { joinOrganic, organicLandingUrls } from "./cmo-seo-organic";
import { articleSearch, changeOutcome } from "./cmo-seo-outcomes";

const payload = publicSeoPayloadSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../test-fixtures/cmo-seo-audit-report.json", import.meta.url),
      "utf8",
    ),
  ),
);
const pageUrl = payload.pageUrls[0]!;
const now = new Date("2026-11-17");
const market = { countryCode: "US", languageCode: "en" } as const;
const step = {
  action: "Answer the buyer's pricing question",
  kind: "content" as const,
  pageUrl,
  why: "A buyer needs the full cost.",
  queries: ["battery price"],
  actionIds: [],
  nextCheck: "Check clicks.",
};
const audit = {
  id: "audit",
  observedAt: now,
  payload: { ...payload, plan: { thesis: "Remove a barrier", steps: [step] } },
};

describe("CMO search decisions", () => {
  it("puts checkout blockers before text edits and keeps a plan step without a finding", () => {
    const plan = searchPlan(audit, pageUrl, market, now)!;
    const choices = chooseDecisions(plan, [], new Set());
    expect(choices.map((c) => c.kind)).toEqual([
      "blocker",
      "blocker",
      "content",
    ]);
    expect(choices[2]).toMatchObject({
      query: "battery price",
      nextCheck: step.nextCheck,
    });
  });
  it("keeps a dismissal through a reworded report and suppresses assigned and completed work", () => {
    const original = searchPlan(audit, pageUrl, market, now)!;
    const choices = chooseDecisions(original, [], new Set());
    const next = searchPlan(
      {
        ...audit,
        id: "new",
        payload: {
          ...payload,
          plan: { steps: [{ ...step, action: "Explain the cost" }] },
        },
      },
      pageUrl,
      market,
      now,
    )!;
    const keys = choices.map((c) => c.key);
    const selected = chooseDecisions(
      next,
      [
        { id: "old", key: keys[2]!, status: "dismissed" },
        { id: "closed", key: keys[0]!, status: "verified" },
      ],
      new Set(choices[1]!.actionIds),
    );
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.some((c) => keys.includes(c.key))).toBe(false);
  });
  it("reuses and respects a skipped audit idea when a plan repeats it without finding ids", () => {
    const report = {
      ...audit,
      payload: {
        ...audit.payload,
        actions: [
          {
            ...payload.actions[0]!,
            title: step.action,
            pageUrl,
            findingIds: [],
          },
        ],
      },
    };
    const plan = searchPlan(report, pageUrl, market, now)!;
    const [seed] = auditSeeds("test", report);
    const pick = (status: string) =>
      chooseDecisions(
        plan,
        [{ id: "idea", key: seed!.key, kind: "idea", status }],
        new Set(),
      ).find((d) => d.title === step.action);
    expect(pick("open")?.suggestionId).toBe("idea");
    expect(pick("dismissed")).toBeUndefined();
  });

  it("opens existing work for the same buyer question and respects its dismissal", () => {
    const plan = searchPlan(audit, pageUrl, market, now)!;
    const idea = chooseDecisions(plan, [], new Set())[2]!;
    const receipt = {
      id: "idea",
      key: idea.key,
      status: "open",
      kind: "idea",
    };
    const draft = {
      id: "draft",
      key: "article:battery price",
      status: "open",
      kind: "article",
    };
    const pick = (work: (typeof draft)[]) =>
      chooseDecisions(plan, work, new Set()).find((d) => d.key === idea.key);
    expect(pick([receipt, draft])?.suggestionId).toBe("draft");
    expect(pick([receipt, { ...draft, status: "dismissed" }])).toBeUndefined();
    expect(
      pick([{ ...receipt, kind: "page_change" }, draft])?.suggestionId,
    ).toBe("idea");
  });
  it("rejects outdated evidence, another market or a different website", () => {
    expect(
      searchPlan(audit, pageUrl, market, new Date("2026-12-19")),
    ).toBeUndefined();
    expect(
      searchPlan(audit, pageUrl, { ...market, countryCode: "DE" }, now),
    ).toBeUndefined();
    expect(
      searchPlan(audit, "https://other.example/", market, now),
    ).toBeUndefined();
  });
  it("accepts a measured canonical URL only on this site and hides raw comparison data", () => {
    const id = "acf0eb15-35e4-498d-ac34-a4a1f5c969e7";
    const changeSource = "cuso_done";
    const change = {
      pageUrl,
      doneAt: now.toISOString(),
      verifiedAt: "2026-11-24T00:00:00Z",
    };
    function measured(measuredUrl: string) {
      return changeOutcome(
        change,
        {
          id,
          pageUrl,
          measuredUrl,
          changeSource,
          changedAt: now,
          verdictAt: null,
          updatedAt: new Date("2026-12-30"),
          windowStart: null,
          windowEnd: null,
          state: "measured",
          title: null,
          kind: null,
          reason: null,
          verdict: {
            schema: "sokosumi.seo-impact/1",
            impactId: id,
            pageUrl: measuredUrl,
            property: "sc-domain:battery-sensei.app",
            changedAt: change.doneAt,
            changeSource,
            observedAt: "2026-12-30",
            windowCrawl: "2026-11-24",
            state: "tested",
            verdict: { verdict: "effect detected", direction: "up" },
            controlled: true,
            comparison: {
              pageUrl: "https://battery-sensei.app/private-control",
            },
            windows: { window: { start: "2026-11-24", end: "2026-12-21" } },
            retryAfter: null,
          },
        },
        "battery-sensei.app",
        true,
      );
    }
    expect(measured("https://www.battery-sensei.app/")).toEqual({
      verdict: {
        outcome: "effect detected",
        direction: "up",
        controlled: true,
        windowStart: "2026-11-24",
        windowEnd: "2026-12-21",
      },
    });
    expect(measured("https://other.example/")).toEqual({});
  });
  it("does not apply an earlier measurement window to a reopened or unverified change", () => {
    const row = {
      id: "row",
      pageUrl,
      changeSource: "cuso_done",
      changedAt: now,
      verdictAt: null,
      updatedAt: now,
      windowStart: null,
      windowEnd: new Date("2026-12-09"),
      state: "waiting_window",
      verdict: null,
      title: null,
      kind: null,
      reason: null,
    };
    const change = {
      pageUrl,
      doneAt: now.toISOString(),
      verifiedAt: "2026-11-24T00:00:00Z",
    };
    const check = (patch: { doneAt?: string; verifiedAt?: string | null }) =>
      changeOutcome({ ...change, ...patch }, row, "battery-sensei.app", true);
    expect(check({})).toEqual({ readyOn: "2026-12-16" });
    expect(check({ verifiedAt: null })).toEqual({});
    expect(check({ doneAt: "2026-11-23T00:00:00Z" })).toEqual({});
  });
});

describe("verified page measurement", () => {
  const change = {
    suggestionId: "id",
    pageUrl,
    title: "Article",
    doneAt: now.toISOString(),
    verifiedAt: now.toISOString(),
  };
  const query = {
    propertyId: "properties/123",
    provider: "ga4" as const,
    channel: "organic" as const,
    from: "2026-11-18",
    to: "2026-11-24",
    pageUrls: [pageUrl],
  };
  const landing = {
    rowCount: 1,
    metadata: { timeZone: "UTC" },
    dimensionHeaders: [{ name: "landingPagePlusQueryString" }],
    metricHeaders: [
      "sessions",
      "keyEvents",
      "userEngagementDuration",
      "screenPageViews",
    ].map((name) => ({ name })),
    rows: [
      {
        dimensionValues: [{ value: "/" }],
        metricValues: ["14", "3", "40", "30"].map((value) => ({ value })),
      },
    ],
  };
  const events = {
    rowCount: 1,
    metadata: { timeZone: "UTC" },
    dimensionHeaders: [...landing.dimensionHeaders, { name: "eventName" }],
    metricHeaders: [{ name: "eventCount" }],
    rows: [
      {
        dimensionValues: [{ value: "/" }, { value: "sign_up" }],
        metricValues: [{ value: "2" }],
      },
    ],
  };
  it("keeps the approved host measurable when a second hostname appears in the history", () => {
    const www = new URL("/guide", pageUrl);
    www.hostname = "www." + www.hostname;
    const history = [
      change,
      { ...change, pageUrl: www.href },
      { ...change, pageUrl: pageUrl + "?ref=post" },
    ];
    expect(organicLandingUrls(history, pageUrl, query.from)).toEqual([pageUrl]);
    expect(organicLandingUrls(history, www.href, query.from)).toEqual([
      www.href,
    ]);
  });
  it("attributes only reported events once per landing URL and keeps unknown purchases out", () => {
    const [first, other] = joinOrganic(
      [change, { ...change, suggestionId: "other" }],
      query,
      landing,
      events,
    );
    expect(first?.organic).toMatchObject({
      sessions: 14,
      keyEvents: 3,
      signups: 2,
    });
    expect(first?.organic?.purchases).toBeUndefined();
    expect(other?.organic).toBeUndefined();
    expect(
      joinOrganic([change], query, landing, { ...events, rowCount: 2 })[0]
        ?.organic?.signups,
    ).toBeUndefined();
  });
  it("excludes a window overlapping verification in the property's time zone", () => {
    const row = { ...change, verifiedAt: "2026-11-17T23:15:00Z" };
    expect(
      joinOrganic(
        [row],
        query,
        { ...landing, metadata: { timeZone: "Europe/Prague" } },
        events,
      )[0]?.organic,
    ).toBeUndefined();
  });
  it("requires a post-publication search window and an exact reported URL", () => {
    const report = {
      ...query,
      rows: [
        { pageUrl, clicks: 4, impressions: 32 },
        { pageUrl: pageUrl + "other", clicks: 99, impressions: 240 },
      ],
    };
    expect(articleSearch(pageUrl, now, report)).toMatchObject({
      clicks: 4,
      impressions: 32,
    });
    expect(articleSearch(pageUrl + "unknown", now, report)).toBeUndefined();
    expect(
      articleSearch(pageUrl, new Date("2026-11-19"), report),
    ).toBeUndefined();
  });
});

describe("published article verification", () => {
  const words = Array.from({ length: 100 }, (_, i) => "example" + i);
  const draft = words.join(" ");
  it("rejects a short middle excerpt and hidden copies of the draft", () => {
    expect(articleMatches(draft, words.slice(45, 60).join(" "))).toBe(false);
    for (const attr of [
      "hidden",
      'aria-hidden="true"',
      'style="display: none"',
    ]) {
      expect(
        articleMatches(draft, `<div ${attr}><b>heading</b>${draft}</div>`),
      ).toBe(false);
    }
    expect(
      articleMatches(draft, `<div hidden>old</div><article>${draft}</article>`),
    ).toBe(true);
  });
  it("recognizes a published article in a language without spaces between words", () => {
    const text =
      "パソコンの電池の状態を調べるには、まず設定画面を開きます。次に現在の最大容量を確認して新品のときの数値と比較してください。充電が一日持たなくなった原因を判断する手掛かりになります。";
    expect(articleMatches(text, `<article>${text}</article>`)).toBe(true);
  });
});
