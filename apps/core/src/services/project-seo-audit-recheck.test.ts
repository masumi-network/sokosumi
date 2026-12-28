import { describe, expect, it } from "vitest";

import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import { seoRecheckSummarySchema } from "@/schemas/seo-recheck.schema";

import {
  contradicts,
  type RecheckAudit,
  readsByIssue,
  recheckSeoAuditActions,
} from "./project-seo-audit-recheck";
import { seoRecheckRecord } from "./project-seo-recheck-record";

const PAGE = "https://example.test/pricing";
const KEY = "0123456789abcdef";
const FINAL = "https://example.test/pricing/";
type Check = PublicSeoPayload["checks"][number];

const row = (result: Check["result"], patch: Partial<Check> = {}): Check => ({
  rowId: "title",
  pageUrl: PAGE,
  device: "mobile",
  result,
  ruleKey: KEY,
  pageOnly: true,
  finalUrl: FINAL,
  ...patch,
});

function audit(
  id: string,
  day: number,
  checks: Check[],
  patch: Partial<PublicSeoPayload> = {},
): RecheckAudit {
  const observedAt = new Date(Date.UTC(2026, 10, day));
  return {
    id,
    observedAt,
    payload: {
      version: 1,
      kind: "audit_full",
      requestId: null,
      pageUrls: [PAGE],
      observedAt: observedAt.toISOString(),
      countryCode: "US",
      languageCode: "en",
      rulebookVersion: "r1",
      checks,
      keywords: [],
      competitors: [],
      findings: checks
        .filter((check) => check.result === "fired")
        .map((check) => ({
          id: `${check.rowId}:${check.device}`,
          pageUrl: check.pageUrl,
          device: check.device,
          rowId: check.rowId,
          title: check.rowId,
          severity: "major",
          evidence: [],
          sourceRef: id,
          observedAt: observedAt.toISOString(),
        })),
      actions: [
        {
          id: "1",
          pageUrl: PAGE,
          findingIds: checks
            .filter((check) => check.result === "fired")
            .map((check) => `${check.rowId}:${check.device}`),
          title: "Fix it",
          why: "why",
          effort: "low",
          expectedEffect: "more clicks",
          edit: null,
        },
      ],
      coverage: { checked: 0, skipped: 0, failed: 0 },
      notes: [],
      ...patch,
    },
  };
}

const recheck = (next: RecheckAudit, ...earlier: RecheckAudit[]) =>
  recheckSeoAuditActions(next, earlier).find(
    (item) => item.observationId === earlier[0]!.id,
  );

describe("recheckSeoAuditActions", () => {
  it("closes an action whose page-only rule now passes at the same final address", () => {
    const result = recheck(
      audit("n", 9, [row("pass")]),
      audit("e", 1, [row("fired")]),
    );
    expect(result).toMatchObject({ status: "done", actionId: "1" });
    expect(result?.pairs).toEqual([
      {
        pageUrl: PAGE,
        rowId: "title",
        device: "mobile",
        outcome: "closed",
        baselineObservationId: "e",
        baselineObservedAt: "2026-11-01T00:00:00.000Z",
        checkedObservationId: "n",
        ruleKey: KEY,
        finalUrl: FINAL,
      },
    ]);
  });

  it("ignores an out-of-market pass both as a recheck and as a baseline", () => {
    const earlier = audit("e", 1, [row("fired")]);
    const other = audit("x", 5, [row("pass", { outsideSiteMarket: true })]);
    const next = audit("n", 9, [row("pass")]);

    expect(recheck(other, earlier)?.status).toBe("not_compared");
    expect(recheck(next, earlier, other)?.pairs[0]).toMatchObject({
      outcome: "closed",
      baselineObservationId: earlier.id,
    });
  });

  it.each([
    ["a changed rule key", { ruleKey: "fedcba9876543210" }],
    ["no final address", { finalUrl: undefined }],
    ["another final address", { finalUrl: "https://example.test/new" }],
    ["a rule the render decided", { pageOnly: undefined }],
  ])("does not read a pass as a fix with %s", (_label, patch) => {
    const result = recheck(
      audit("n", 9, [row("pass", patch)]),
      audit("e", 1, [row("fired")]),
    );
    expect(result?.status).toBe("not_compared");
    expect(result?.pairs[0]?.outcome).toBe("not_compared");
  });

  it.each([
    ["the newer audit", "n"],
    ["the action's own audit", "e"],
  ])("closes no action when %s is a focused audit", (_label, focused) => {
    const kind = (id: string) =>
      id === focused ? { kind: "audit_lite" as const } : {};
    const result = recheck(
      audit("n", 9, [row("pass")], kind("n")),
      audit("e", 1, [row("fired")], kind("e")),
    );
    expect(result?.status).toBe("not_compared");
  });

  it("pairs no row of another market", () => {
    const result = recheck(
      audit("n", 9, [row("pass")], { countryCode: "DE" }),
      audit("e", 1, [row("fired")]),
    );
    expect(result?.status).toBe("not_compared");
    expect(result?.pairs[0]?.baselineObservationId).toBeNull();
  });

  it("keeps an action open while the same rule still fires", () => {
    expect(
      recheck(audit("n", 9, [row("fired")]), audit("e", 1, [row("fired")]))
        ?.status,
    ).toBe("open");
  });

  it("falls back to the rulebook for reports without rule keys", () => {
    const old = { ruleKey: undefined, pageOnly: undefined } as const;
    const earlier = audit("e", 1, [row("fired", old)]);
    expect(recheck(audit("n", 9, [row("fired", old)]), earlier)?.status).toBe(
      "open",
    );
    expect(
      recheck(
        audit("n", 9, [row("fired", old)], { rulebookVersion: "r2" }),
        earlier,
      )?.status,
    ).toBe("not_compared");
    // Without a rule key a pass never closes the action.
    expect(recheck(audit("n", 9, [row("pass", old)]), earlier)?.status).toBe(
      "not_compared",
    );
  });

  it("marks an action partial when only some of its rules closed", () => {
    const desktop = { device: "desktop" } as const;
    const result = recheck(
      audit("n", 9, [row("pass"), row("fired", desktop)]),
      audit("e", 1, [row("fired"), row("fired", desktop)]),
    );
    expect(result?.status).toBe("partial");
    expect(result?.pairs.map((pair) => pair.outcome)).toEqual([
      "closed",
      "still_fired",
    ]);
  });

  it("takes the newest read before the new audit as the baseline", () => {
    const earlier = audit("e", 1, [row("fired")]);
    // A blocked row is no read: the action's own audit stays the baseline.
    const blocked = recheck(
      audit("n", 9, [row("pass")]),
      earlier,
      audit("m", 5, [row("blocked")], { actions: [] }),
    );
    expect(blocked?.pairs[0]).toMatchObject({
      outcome: "closed",
      baselineObservationId: "e",
    });
    // A pass in between already read the fix: the new pass shows no change.
    const passed = recheck(
      audit("n", 9, [row("pass")]),
      earlier,
      audit("m", 5, [row("pass")], { actions: [] }),
    );
    expect(passed?.pairs[0]).toMatchObject({
      outcome: "not_compared",
      baselineObservationId: "m",
    });
  });

  it("leaves out skipped actions and audits not before the new one", () => {
    const next = audit("n", 9, [row("pass")]);
    const earlier = audit("e", 1, [row("fired")]);
    expect(
      recheckSeoAuditActions(next, [earlier], () => ({
        status: "done",
        pairs: [],
      })),
    ).toEqual([]);
    expect(
      recheckSeoAuditActions(next, [audit("later", 10, [row("fired")])]),
    ).toEqual([]);
  });

  it("cannot compare an action that names no finding", () => {
    const earlier = audit("e", 1, [row("fired")]);
    earlier.payload.actions[0]!.findingIds = [];
    expect(recheck(audit("n", 9, [row("pass")]), earlier)).toMatchObject({
      status: "not_compared",
      pairs: [],
    });
  });

  it("keeps a pair an earlier recheck closed until its rule fires again", () => {
    const desktop = { device: "desktop" } as const;
    const earlier = audit("e", 1, [row("fired"), row("fired", desktop)]);
    const middle = audit("m", 5, [row("pass"), row("fired", desktop)], {
      actions: [],
    });
    const first = recheck(middle, earlier);
    expect(first?.status).toBe("partial");
    const prior = () => first;
    // The mobile row passed at m, so n's pass alone shows no change; the stored close holds.
    const done = recheckSeoAuditActions(
      audit("n", 9, [row("pass"), row("pass", desktop)]),
      [earlier, middle],
      prior,
    )[0];
    expect(done?.status).toBe("done");
    expect(done?.pairs[0]).toMatchObject({
      outcome: "closed",
      checkedObservationId: "m",
    });
    const fired = recheckSeoAuditActions(
      audit("n", 9, [row("fired"), row("pass", desktop)]),
      [earlier, middle],
      prior,
    )[0];
    expect(fired?.pairs[0]?.outcome).toBe("still_fired");
  });

  it("keeps the stored pair of a page a newer audit read", () => {
    const OTHER = "https://example.test/other";
    const other = { pageUrl: OTHER, rowId: "h1" } as const;
    const earlier = audit("e", 1, [row("fired"), row("fired", other)], {
      pageUrls: [PAGE, OTHER],
    });
    const newer = {
      pageUrl: OTHER,
      rowId: "h1",
      device: "mobile",
      outcome: "still_fired",
      baselineObservationId: "e",
      baselineObservedAt: earlier.observedAt.toISOString(),
      checkedObservationId: "b",
      ruleKey: KEY,
      finalUrl: FINAL,
    } as const;
    const prior = () => ({
      status: "open" as const,
      pairs: [
        {
          ...newer,
          pageUrl: PAGE,
          rowId: "title",
          outcome: "not_compared" as const,
          baselineObservationId: null,
          baselineObservedAt: null,
          checkedObservationId: null,
        },
        newer,
      ],
    });
    const newerReads = readsByIssue([
      audit("b", 7, [row("fired", other)], { pageUrls: [OTHER] }).payload,
    ]);
    const [result] = recheckSeoAuditActions(
      audit("n", 5, [row("pass"), row("pass", other)], {
        pageUrls: [PAGE, OTHER],
      }),
      [earlier],
      prior,
      (issue, result) => contradicts(newerReads, issue, result),
    );
    expect(result?.status).toBe("partial");
    expect(result?.pairs).toEqual([
      expect.objectContaining({ pageUrl: PAGE, outcome: "closed" }),
      newer,
    ]);
  });

  it("does not close a page a newer audit read before any recheck stored it", () => {
    const OTHER = "https://example.test/other";
    const other = { pageUrl: OTHER, rowId: "h1" } as const;
    const earlier = audit("e", 1, [row("fired"), row("fired", other)], {
      pageUrls: [PAGE, OTHER],
    });
    const newerReads = readsByIssue([
      audit("b", 7, [row("fired", other)], { pageUrls: [OTHER] }).payload,
    ]);
    const [result] = recheckSeoAuditActions(
      audit("n", 5, [row("pass"), row("pass", other)], {
        pageUrls: [PAGE, OTHER],
      }),
      [earlier],
      () => undefined,
      (issue, result) => contradicts(newerReads, issue, result),
    );
    expect(result?.status).toBe("partial");
    expect(result?.pairs).toEqual([
      expect.objectContaining({ pageUrl: PAGE, outcome: "closed" }),
      expect.objectContaining({ pageUrl: OTHER, outcome: "not_compared" }),
    ]);
  });

  it("lets a late pass close a page a newer audit read under another rule", () => {
    const newerReads = readsByIssue([
      audit("b", 7, [row("fired", { ruleKey: "fedcba9876543210" })]).payload,
    ]);
    const [result] = recheckSeoAuditActions(
      audit("n", 5, [row("pass")]),
      [audit("e", 1, [row("fired")])],
      () => undefined,
      (issue, result) => contradicts(newerReads, issue, result),
    );
    expect(result?.pairs).toEqual([
      expect.objectContaining({ pageUrl: PAGE, outcome: "closed" }),
    ]);
  });

  it("keeps an action open a newer audit still fires under the same rule before a rule change", () => {
    const newerReads = readsByIssue([
      audit("b", 7, [row("fired")]).payload,
      audit("c", 9, [row("fired", { ruleKey: "fedcba9876543210" })]).payload,
    ]);
    const [result] = recheckSeoAuditActions(
      audit("n", 5, [row("pass")]),
      [audit("e", 1, [row("fired")])],
      () => undefined,
      (issue, result) => contradicts(newerReads, issue, result),
    );
    expect(result?.status).not.toBe("done");
    expect(result?.pairs).not.toContainEqual(
      expect.objectContaining({ outcome: "closed" }),
    );
  });

  it("lets a late audit close a page a newer audit could not read", () => {
    const newerReads = readsByIssue([
      audit("b", 7, [row("blocked")], { actions: [] }).payload,
    ]);
    const [result] = recheckSeoAuditActions(
      audit("n", 5, [row("pass")]),
      [audit("e", 1, [row("fired")])],
      () => undefined,
      (issue, result) => contradicts(newerReads, issue, result),
    );
    expect(result?.pairs).toEqual([
      expect.objectContaining({ pageUrl: PAGE, outcome: "closed" }),
    ]);
  });
});

describe("seoRecheckRecord", () => {
  it("compares issue findings without actions, retaining blocked and missing rows", () => {
    const baseline = audit(
      "b",
      1,
      [
        row("fired"),
        row("fired", { rowId: "description" }),
        row("fired", { rowId: "heading" }),
        row("fired", { rowId: "absent" }),
        row("fired", { rowId: "note" }),
      ],
      { actions: [] },
    );
    baseline.payload.findings[4]!.severity = "note";
    const next = audit("n", 2, [
      row("pass"),
      row("fired", { rowId: "description" }),
      row("blocked", { rowId: "heading" }),
    ]);
    const result = seoRecheckRecord(next, [baseline]);

    if (!result.baselineId) throw new Error("Expected a comparable audit");
    expect(result.findingIndices).toEqual({
      passed: [0],
      stillOpen: [1],
      unverified: [2, 3],
    });
    expect(seoRecheckSummarySchema.parse(result)).toEqual({
      baselineId: baseline.id,
      baselineAt: baseline.observedAt.toISOString(),
      findings: { passed: 1, stillOpen: 1, unverified: 2 },
      actions: { passed: 0, partial: 0, stillOpen: 0, unverified: 0 },
    });
  });

  it("requires every linked finding to pass and retains unsupported actions", () => {
    const baseline = audit("b", 1, [
      row("fired"),
      row("fired", { device: "desktop" }),
    ]);
    const action = baseline.payload.actions[0]!;
    baseline.payload.actions.push(
      { ...action, id: "2", findingIds: ["title:mobile"] },
      { ...action, id: "3", findingIds: ["title:desktop"] },
      { ...action, id: "4", findingIds: ["unknown"] },
      { ...action, id: "5", findingIds: [] },
      { ...action, id: "6", findingIds: ["title:mobile", "unknown"] },
    );
    const next = audit("n", 2, [
      row("pass"),
      row("fired", { device: "desktop" }),
    ]);
    expect(seoRecheckRecord(next, [baseline])).toMatchObject({
      actions: { passed: 1, partial: 2, stillOpen: 1, unverified: 2 },
      actionIndices: {
        passed: [1],
        partial: [0, 5],
        stillOpen: [2],
        unverified: [3, 4],
      },
    });
  });

  it("uses the last site and market full audit, skipping unrelated and focused checks", () => {
    const baseline = audit("b", 1, [row("fired")]);
    const focused = audit("f", 2, [row("fired")], { kind: "page_check" });
    const unrelated = [
      audit("later", 9, [row("fired")]),
      audit("site", 5, [row("fired")], { pageUrls: ["https://other.test/"] }),
      audit("lang", 4, [row("fired")], { languageCode: "es" }),
      audit("market", 3, [row("fired")], { countryCode: "GB" }),
    ];
    const next = audit("n", 6, [row("pass")]);
    expect(
      seoRecheckRecord(next, [...unrelated, focused, baseline]),
    ).toMatchObject({
      baselineId: "b",
      actions: { passed: 1 },
    });
    const none = seoRecheckRecord(next, [...unrelated, focused]);
    expect(none.reason).toBe("no_baseline");
    expect(seoRecheckSummarySchema.safeParse(none).success).toBe(false);
  });

  it("selects an overlapping page for a focused check without treating the pass as a fix", () => {
    const baseline = audit("b", 1, [row("fired")], { kind: "audit_lite" });
    const other = audit("o", 2, [row("fired")], {
      pageUrls: ["https://example.test/other"],
    });
    const next = audit("n", 3, [row("pass")], { kind: "page_check" });
    expect(seoRecheckRecord(next, [other, baseline])).toMatchObject({
      baselineId: "b",
      actions: { unverified: 1 },
      findings: { unverified: 1 },
    });
  });

  it.each([
    [row("pass"), row("fired")],
    [row("blocked"), row("pass")],
    [row("pass", { pageOnly: undefined })],
    [row("pass", { finalUrl: "https://example.test/redirect" })],
    [row("fired", { finalUrl: "https://example.test/redirect" })],
    [row("pass", { device: "desktop" })],
    [row("pass", { ruleKey: "fedcba9876543210" })],
    [row("pass", { outsideSiteMarket: true })],
    [row("pass", { pageUrl: "https://example.test/other" })],
  ])("rejects ambiguous or incompatible rows %#", (...checks) => {
    const baseline = audit("b", 1, [row("fired")]);
    const next = audit("n", 2, checks);
    expect(seoRecheckRecord(next, [baseline])).toMatchObject({
      actions: { unverified: 1 },
      findings: { unverified: 1 },
    });
    expect(recheck(next, baseline)?.status).not.toBe("done");
  });

  it("counts a finding without a device once and requires both previous failures to pass", () => {
    const desktop = { device: "desktop" } as const;
    const baseline = audit("b", 1, [row("fired"), row("fired", desktop)]);
    const finding = baseline.payload.findings[0]!;
    baseline.payload.findings = [{ ...finding, device: null }];
    baseline.payload.actions[0]!.findingIds = [finding.id];

    const pass = audit("p", 2, [row("pass"), row("pass", desktop)]);
    const missing = audit("m", 2, [row("pass")]);
    const open = audit("o", 2, [row("pass"), row("fired", desktop)]);
    expect(seoRecheckRecord(pass, [baseline])).toMatchObject({
      findings: { passed: 1, unverified: 0 },
      actions: { passed: 1 },
    });
    expect(recheck(pass, baseline)).toMatchObject({
      status: "done",
      pairs: [{ device: "desktop" }, { device: "mobile" }],
    });
    expect(seoRecheckRecord(missing, [baseline])).toMatchObject({
      findings: { unverified: 1 },
      actions: { unverified: 1 },
    });
    expect(recheck(missing, baseline)?.status).not.toBe("done");
    expect(seoRecheckRecord(open, [baseline])).toMatchObject({
      findings: { stillOpen: 1 },
      actions: { stillOpen: 1 },
    });
    baseline.payload.checks = [row("fired")];
    expect(seoRecheckRecord(pass, [baseline])).toMatchObject({
      findings: { unverified: 1 },
    });
    expect(recheck(pass, baseline)?.status).not.toBe("done");
  });

  it("keeps non-page passes as evidence without crediting a fix", () => {
    const nonPage = { pageOnly: undefined };
    const baseline = audit("b", 1, [row("fired", nonPage)]);
    const pass = audit("n", 2, [row("pass", nonPage)]);
    const record = seoRecheckRecord(pass, [baseline]);
    expect(record).toMatchObject({
      nonPagePassIndices: [0],
      findings: { unverified: 1, passed: 0 },
      actions: { unverified: 1, passed: 0 },
    });
    expect(recheck(pass, baseline)?.status).toBe("not_compared");
    expect(seoRecheckSummarySchema.parse(record)).not.toHaveProperty(
      "nonPagePassIndices",
    );
    pass.payload.checks[0]!.ruleKey = "fedcba9876543210";
    expect(seoRecheckRecord(pass, [baseline])).toMatchObject({
      nonPagePassIndices: [],
    });
  });

  it("limits a focused comparison to the requested page, preserving baseline indices", () => {
    const other = "https://example.test/other";
    const baseline = audit(
      "b",
      1,
      [row("fired", { pageUrl: other, rowId: "heading" }), row("fired")],
      { pageUrls: [other, PAGE] },
    );
    const action = baseline.payload.actions[0]!;
    baseline.payload.actions = [
      {
        ...action,
        id: "other",
        pageUrl: other,
        findingIds: ["heading:mobile"],
      },
      { ...action, findingIds: ["title:mobile"] },
    ];
    const next = audit("n", 2, [row("fired")], { kind: "page_check" });
    expect(seoRecheckRecord(next, [baseline])).toMatchObject({
      findingIndices: { stillOpen: [1], unverified: [] },
      actionIndices: { stillOpen: [1], unverified: [] },
    });
  });

  it("rejects a pass contradicted by a current issue finding", () => {
    const baseline = audit("b", 1, [row("fired")]);
    const next = audit("n", 2, [row("pass")], {
      findings: baseline.payload.findings,
    });
    expect(seoRecheckRecord(next, [baseline])).toMatchObject({
      findings: { unverified: 1 },
    });
    expect(recheck(next, baseline)?.status).not.toBe("done");
  });
});
