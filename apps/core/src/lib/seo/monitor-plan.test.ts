import { describe, expect, it } from "vitest";

import { seoTaskPacket } from "@/services/project-seo-analysis-request";
import {
  hasReadableSeoMonitorPlan,
  parseSeoMonitorPlan,
  SEO_MONITOR_MARKER,
  savedScheduleSummaryForUser,
  seoMonitorAuditId,
  seoMonitorDescriptionForUser,
  seoMonitorDescriptionWithRule,
  taskScheduleDescriptionForWrite,
} from "./monitor-plan";

const AUDIT_ID = "11111111-1111-4111-8111-111111111111";
const PAGE_ID = "22222222-2222-4222-8222-222222222222";
const plan = {
  cadence: "weekly",
  timeZone: "Europe/Oslo",
  targetRunCount: 2,
  scopeVersion: 1,
  analysis: {
    kind: "page_check",
    pageIds: [PAGE_ID],
    countryCode: "US",
    languageCode: "en",
    devices: ["desktop"],
    coworkerId: "seo-coworker",
    idempotencyKey: "monitor-template",
  },
};

function description(packet: object): string {
  return SEO_MONITOR_MARKER + JSON.stringify(packet);
}

describe("SEO monitor owner protocol", () => {
  it.each(["includeSitemaps", "includePropertyTotals", "includePageDiscovery"])(
    "rejects a public monitor template that claims %s consent",
    (field) => {
      const packet = {
        version: 1,
        ...plan,
        analysis: { ...plan.analysis, kind: "audit_full", [field]: true },
      };
      expect(() => parseSeoMonitorPlan(description(packet))).toThrow(
        /bounded public analysis/,
      );
    },
  );
  it("retains an independent Audit identity without exposing protocol details in user copy", () => {
    const body = description({ version: 2, auditId: AUDIT_ID, ...plan });
    expect(parseSeoMonitorPlan(body)).toMatchObject({
      version: 2,
      auditId: AUDIT_ID,
      analysis: { pageIds: [PAGE_ID] },
    });
    expect(seoMonitorDescriptionForUser(body)).toBe(
      "Weekly page checks for 1 saved page. Ends after 2 scheduled runs. Time zone: Europe/Oslo.",
    );
  });

  it("identifies only the audit in a readable v2 plan, including equivalent UUID spellings", () => {
    const id = "abcdefff-1111-4111-8111-111111111111";
    const body = description({
      version: 2,
      auditId: id.toUpperCase(),
      ...plan,
    }).replace("ABC", "\\u0041BC");
    expect(seoMonitorAuditId(body)).toBe(id);
    expect(
      seoMonitorAuditId(
        description({
          version: 1,
          ...plan,
          analysis: { ...plan.analysis, pageIds: [id] },
        }),
      ),
    ).toBeNull();
    expect(seoMonitorAuditId(SEO_MONITOR_MARKER + id)).toBeNull();
  });

  it("keeps legacy Project packets and rejects missing or ambiguous Audit ownership", () => {
    expect(
      parseSeoMonitorPlan(description({ version: 1, ...plan })),
    ).toMatchObject({
      version: 1,
    });
    for (const owner of [
      { version: 2 },
      { version: 2, auditId: "invalid" },
      { version: 1, auditId: AUDIT_ID },
    ])
      expect(() =>
        parseSeoMonitorPlan(description({ ...owner, ...plan })),
      ).toThrow();
  });

  it("keeps Audit monitor Runs bounded to saved pages and the approved Coworker", () => {
    // A scheduled full audit is bounded by its saved pages and its own limits, like a one-off one.
    expect(
      parseSeoMonitorPlan(
        description({
          version: 2,
          auditId: AUDIT_ID,
          ...plan,
          analysis: {
            ...plan.analysis,
            kind: "audit_full",
            devices: ["mobile", "desktop"],
          },
        }),
      )?.analysis.kind,
    ).toBe("audit_full");
    for (const analysis of [
      { ...plan.analysis, scopeId: AUDIT_ID },
      {
        ...plan.analysis,
        setupGoal: { pageId: AUDIT_ID, expectedRevision: 0, action: "buy" },
      },
      { ...plan.analysis, pageIds: [] },
      { ...plan.analysis, coworkerId: undefined },
    ])
      expect(() =>
        parseSeoMonitorPlan(
          description({
            version: 2,
            auditId: AUDIT_ID,
            ...plan,
            analysis,
          }),
        ),
      ).toThrow();
  });
});

describe("SEO monitor rule edits", () => {
  const legacy = description({ version: 1, ...plan });
  const rule = (patch: object = {}) => ({
    expr: "30 7 * * MON,THU",
    timezone: "Europe/Berlin",
    endsMode: "NEVER" as const,
    targetRunCount: null,
    ...patch,
  });

  it("rewrites only the rule and keeps the approved pages and check", () => {
    const edited = seoMonitorDescriptionWithRule(legacy, {
      expectedRevision: 3,
      rule: rule(),
    });
    expect(parseSeoMonitorPlan(edited)).toMatchObject({
      version: 1,
      rule: rule(),
      scopeVersion: 1,
      analysis: plan.analysis,
    });
    expect(parseSeoMonitorPlan(edited)?.analysis).toEqual(
      parseSeoMonitorPlan(legacy)?.analysis,
    );
    expect(seoMonitorDescriptionForUser(edited)).toBe(
      "Weekly page checks for 1 saved page. Runs until someone stops it. Time zone: Europe/Berlin.",
    );
  });

  it("reads a legacy packet as the 09:00 rule it ran on", () => {
    expect(parseSeoMonitorPlan(legacy)?.rule).toEqual({
      expr: "0 9 * * 1",
      timezone: "Europe/Oslo",
      endsMode: "AFTER",
      targetRunCount: 2,
    });
  });

  it.each([
    [1, undefined, 4],
    [8, undefined, 2],
    [10, undefined, undefined],
    [1, 11, 11],
    [1, 6, 6],
  ] as const)(
    "keeps the approved related pages after a rule edit (%i selected, %s saved)",
    (count, autoPages, expected) => {
      const pageIds = Array.from({ length: count }, () => crypto.randomUUID());
      const stored = description({
        version: 1,
        scopeVersion: 1,
        rule: rule(),
        autoPages,
        analysis: {
          ...plan.analysis,
          kind: "audit_full",
          devices: ["mobile", "desktop"],
          pageIds,
          fullAuditPrice: {
            kind: "cost_plus",
            version: 1,
            minimumCredits: 750,
            markupPercent: 50,
          },
        },
      });
      const edited = seoMonitorDescriptionWithRule(stored, {
        expectedRevision: 1,
        rule: rule({ expr: "0 9 * * *" }),
      });
      const monitor = parseSeoMonitorPlan(edited)!;
      const packet = seoTaskPacket(
        monitor.analysis,
        pageIds.map((id) => `https://example.test/${id}`),
        "audit-id",
        undefined,
        monitor,
      );
      expect(packet.autoPages).toBe(expected);
    },
  );

  it("accepts monthly and daily rules with a run count", () => {
    for (const expr of ["0 9 31 * *", "5 23 * * *"])
      expect(
        parseSeoMonitorPlan(
          seoMonitorDescriptionWithRule(legacy, {
            expectedRevision: 0,
            rule: rule({ expr, endsMode: "AFTER", targetRunCount: 31 }),
          }),
        )?.rule.expr,
      ).toBe(expr);
  });

  it("refuses a change to the pages, name or assignee", () => {
    for (const blueprint of [
      { name: "Wider" },
      { description: "other" },
      { projectId: AUDIT_ID },
      { assigneeId: "another-coworker" },
    ])
      expect(() =>
        seoMonitorDescriptionWithRule(legacy, {
          expectedRevision: 0,
          rule: rule(),
          ...blueprint,
        }),
      ).toThrow(expect.objectContaining({ status: 409 }));
    expect(() =>
      seoMonitorDescriptionWithRule(legacy, { expectedRevision: 0 }),
    ).toThrow(expect.objectContaining({ status: 409 }));
  });

  it("accepts the repeats of a Sokosumi schedule at one time of day", () => {
    const edit = (patch: object) =>
      seoMonitorDescriptionWithRule(legacy, {
        expectedRevision: 0,
        rule: rule(patch) as never,
      });
    // Weekdays, a custom day rule, an end date, and every N days from an anchor.
    for (const expr of [
      "0 9 * * 1-5",
      "0 9 * 6 *",
      "0 9 1 * MON",
      "0 09 * * *",
    ])
      expect(parseSeoMonitorPlan(edit({ expr }))?.rule.expr).toBe(expr);
    const ends = edit({ endsMode: "ON", endsOn: "2027-01-01T00:00:00.000Z" });
    expect(parseSeoMonitorPlan(ends)?.rule).toMatchObject({
      endsMode: "ON",
      endsOn: "2027-01-01T00:00:00.000Z",
      targetRunCount: null,
    });
    expect(seoMonitorDescriptionForUser(ends)).toContain("Ends on 2027-01-01.");
    // The dialog stores the end of the local day; west of UTC that is the next UTC date.
    const west = edit({
      timezone: "America/New_York",
      endsMode: "ON",
      endsOn: "2027-01-02T04:59:59.999Z",
    });
    expect(seoMonitorDescriptionForUser(west)).toContain("Ends on 2027-01-01.");
    const every = edit({
      expr: "0 9 * * *",
      intervalDays: 3,
      anchorAt: "2027-01-01T08:00:00.000Z",
    });
    expect(parseSeoMonitorPlan(every)?.rule).toMatchObject({
      intervalDays: 3,
      anchorAt: "2027-01-01T08:00:00.000Z",
    });
    expect(seoMonitorDescriptionForUser(every)).toMatch(/^Every 3 days: /);
  });

  it("refuses rules an SEO monitor may not hold", () => {
    for (const patch of [
      // More than one Run a day: each Run is a paid check.
      { expr: "*/15 * * * *" },
      { expr: "0 */2 * * *" },
      { expr: "0 9,17 * * *" },
      { expr: "0 24 * * *" },
      { timezone: "Mars/Olympus" },
      { endsMode: "AFTER", targetRunCount: null },
      { endsMode: "AFTER", targetRunCount: 32 },
      { endsMode: "NEVER", targetRunCount: 3 },
      { endsMode: "ON" },
      { endsMode: "NEVER", endsOn: "2027-01-01T00:00:00.000Z" },
      { intervalDays: 3 },
      { intervalDays: 366, anchorAt: "2027-01-01T00:00:00.000Z" },
      // The columns would keep a step of 1 that the packet drops: every Run would fail the guard.
      { intervalDays: 1, anchorAt: "2027-01-01T00:00:00.000Z" },
    ])
      expect(() =>
        seoMonitorDescriptionWithRule(legacy, {
          expectedRevision: 0,
          rule: rule(patch) as never,
        }),
      ).toThrow(expect.objectContaining({ status: 422 }));
  });

  it("keeps a broken packet closed", () => {
    expect(() =>
      seoMonitorDescriptionWithRule(`${SEO_MONITOR_MARKER}{broken`, {
        expectedRevision: 0,
        rule: rule(),
      }),
    ).toThrow(expect.objectContaining({ status: 409 }));
    expect(hasReadableSeoMonitorPlan(`${SEO_MONITOR_MARKER}{broken`)).toBe(
      false,
    );
    expect(hasReadableSeoMonitorPlan("ordinary prose")).toBe(true);
  });
});

describe("taskScheduleDescriptionForWrite", () => {
  it("keeps a full audit's hidden request line when an edit sends back the text people saw", () => {
    const stored =
      'Full SEO audit of 2 selected pages:\n\nseo_audit: {"version":1}';
    const edit = (description: string) =>
      taskScheduleDescriptionForWrite(stored, {
        expectedRevision: 1,
        description,
      });
    expect(edit("Full SEO audit of 2 selected pages:")).toBeUndefined();
    expect(edit("Full SEO audit of 3 selected pages:")).toBe(
      "Full SEO audit of 3 selected pages:",
    );
    expect(
      taskScheduleDescriptionForWrite("Weekly report", {
        expectedRevision: 1,
        description: "Weekly report",
      }),
    ).toBe("Weekly report");
  });
});

describe("savedScheduleSummaryForUser", () => {
  it("drops a full audit's request line that a saved card cut in the middle", () => {
    expect(
      savedScheduleSummaryForUser(
        'Full SEO audit of 2 selected pages:\n\nseo_audit: {"version":1,"price":{"kind":"co',
      ),
    ).toBe("Full SEO audit of 2 selected pages:");
  });
});
