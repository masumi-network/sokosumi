/**
 * The audit recheck against PostgreSQL: a newer audit marks an earlier action done and tracks its page.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/project-seo-audit-recheck-run.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { seoFullAuditPrice } from "@sokosumi/utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getEnv } from "@/config/env";
import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import prisma from "@/lib/db/prisma";
import { planExperiment } from "@/lib/seo/experiment";
import { originalSeoAuditPacket } from "@/lib/seo/related-page-selection";
import { listAdminSeoAlerts } from "./admin-seo-alerts";

import { listAdminSeoImpactVerdicts } from "./admin-seo-impact";
import { recheckSeoAudit } from "./project-seo-audit-recheck-run";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const env = getEnv();
const previous = env.SEO_IMPACT_TRACKING_ENABLED;
const organizationId = randomUUID(),
  workspaceId = randomUUID(),
  projectId = randomUUID();
const PAGE = "https://battery-sensei.app/pricing";
const BEFORE = new Date("2026-11-01T09:00:00.000Z");
const AFTER = new Date("2026-11-09T09:00:00.000Z");

type Result = "fired" | "pass";
const RULE_KEYS: Record<string, string> = {
  title: "0123456789abcdef",
  description: "1123456789abcdef",
  heading: "2123456789abcdef",
};

/** A stored audit of PAGE whose rules fired or passed. Its one action names every fired rule. */
async function audit(
  observedAt: Date,
  results: Result | Array<[rowId: string, Result]>,
  {
    action = true,
    needsAuditRecheck = true,
    project = projectId,
  }: { action?: boolean; needsAuditRecheck?: boolean; project?: string } = {},
) {
  const rows: Array<[string, Result]> =
    typeof results === "string" ? [["title", results]] : results;
  const checks = rows.map(([rowId, result]) => ({
    rowId,
    pageUrl: PAGE,
    device: "mobile" as const,
    result,
    ruleKey: RULE_KEYS[rowId],
    pageOnly: true as const,
    finalUrl: PAGE,
  }));
  const fired = checks.filter((check) => check.result === "fired");
  const payload: PublicSeoPayload = {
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
    findings: fired.map((check) => ({
      id: `${check.rowId}:mobile`,
      pageUrl: PAGE,
      device: "mobile" as const,
      rowId: check.rowId,
      title: `The ${check.rowId} misses the app name`,
      severity: "major" as const,
      evidence: [],
      sourceRef: "snapshot",
      observedAt: observedAt.toISOString(),
    })),
    actions:
      action && fired.length
        ? [
            {
              id: "1",
              pageUrl: PAGE,
              findingIds: fired.map((check) => `${check.rowId}:mobile`),
              title: "Name the app in the title",
              why: "Searchers look for it by name.",
              effort: "low",
              expectedEffect: "More clicks",
              edit: null,
            },
          ]
        : [],
    coverage: { checked: 1, skipped: 0, failed: 0 },
    notes: [],
  };
  return await prisma.projectSeoObservation.create({
    data: {
      projectId: project,
      kind: "audit_full",
      source: "seo_coworker",
      sourceKey: `test:${randomUUID()}`,
      artifactHash: randomUUID(),
      payload,
      observedAt,
      needsAuditRecheck,
    },
  });
}

const verdicts = () =>
  prisma.projectSeoImpactVerdict.findMany({ where: { projectId } });
const statuses = () =>
  prisma.projectSeoAuditActionStatus.findMany({
    where: { observation: { projectId } },
  });

describe.skipIf(!enabled)("SEO audit recheck against PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.organization.create({
      data: {
        id: organizationId,
        slug: organizationId,
        name: "battery-sensei.app",
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.project.create({
      data: { id: projectId, workspaceId, name: "Cuso" },
    });
  });

  beforeEach(async () => {
    env.SEO_IMPACT_TRACKING_ENABLED = true;
    await prisma.projectSeoObservation.deleteMany({ where: { projectId } });
    await prisma.projectSeoImpactVerdict.deleteMany({ where: { projectId } });
    await prisma.projectSeoSuggestion.deleteMany({ where: { projectId } });
  });

  afterAll(async () => {
    env.SEO_IMPACT_TRACKING_ENABLED = previous;
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  });

  it("keeps a frozen assignment and one verified outcome across rechecks and traffic ramps", async () => {
    const original = {
      key: env.EXPERIMENT_ASSIGNMENT_KEY,
      rollouts: env.EXPERIMENT_ROLLOUTS,
    };
    const test = randomUUID(),
      indexId = randomUUID(),
      taskId = randomUUID();
    const settings = (epoch: number, candidateBps: number) =>
      JSON.stringify({
        "seo.full.plan.v1": {
          test,
          epoch,
          candidateBps,
          enrollmentBps: 10000,
          candidate: "candidate",
        },
      });
    try {
      env.EXPERIMENT_ASSIGNMENT_KEY = randomUUID();
      env.EXPERIMENT_ROLLOUTS = settings(1, 10000);
      const packet = {
        price: seoFullAuditPrice(),
        requestId: indexId,
        pageUrls: [PAGE],
      };
      const decision = await prisma.$transaction((tx) =>
        planExperiment(tx, workspaceId, indexId, packet),
      );
      if (!decision) throw new Error("Missing test decision");
      await prisma.projectSeoAnalysis.create({
        data: {
          id: indexId,
          projectId,
          taskId,
          requestedBy: randomUUID(),
          idempotencyKey: randomUUID(),
          kind: "audit_full",
          requestHash: randomUUID(),
          pageIds: [],
          createdAt: new Date("2020-01-01T00:00:00Z"),
          request: {
            ...decision.packet,
            fullAuditBillingContext: { workspaceId },
            experimentAssignment: decision.assignment,
          },
        },
      });
      env.EXPERIMENT_ROLLOUTS = settings(2, 0);
      const repeat = await prisma.$transaction((tx) =>
        planExperiment(tx, workspaceId, randomUUID(), packet),
      );
      expect(repeat?.assignment).toEqual(decision.assignment);

      const first = await audit(new Date("2020-01-01T00:01:00Z"), "fired");
      await prisma.projectSeoObservation.update({
        where: { id: first.id },
        data: {
          sourceTaskId: taskId,
          createdAt: new Date("2020-01-01T00:02:00Z"),
        },
      });
      const next = await audit(new Date("2020-01-04T00:01:00Z"), "pass");
      await recheckSeoAudit(next.id);
      await recheckSeoAudit(next.id);
      const stored = await prisma.projectSeoAnalysis.findUniqueOrThrow({
        where: { id: indexId },
      });
      expect(originalSeoAuditPacket(stored.request)).toEqual(decision.packet);
      expect(stored.request).toMatchObject({
        experimentVerified: {
          baseline: first.id,
          check: next.id,
          row: "title",
        },
      });
      const report = await listAdminSeoAlerts({
        period: "7",
        page: 1,
        view: "billing",
      });
      const cohort = report.experiments?.find((item) => item.test === test);
      expect(cohort?.arms[1]).toMatchObject({
        assigned: 1,
        mature: 1,
        verified: 1,
        observed: 1,
        p95Ms: 120000,
        meanCostMicroUsd: null,
      });
    } finally {
      env.EXPERIMENT_ASSIGNMENT_KEY = original.key;
      env.EXPERIMENT_ROLLOUTS = original.rollouts;
    }
  });

  it("shows the audit observation dates for the rule that closed", async () => {
    await audit(BEFORE, "fired");
    const next = await audit(AFTER, "pass");
    await recheckSeoAudit(next.id);

    const { rows } = await listAdminSeoImpactVerdicts({ period: "all" });
    expect(
      rows.find((row) => row.projectId === projectId)?.closingEvidence,
    ).toEqual([
      {
        rowId: "title",
        device: "mobile",
        baselineObservedAt: BEFORE.toISOString(),
        checkedObservedAt: AFTER.toISOString(),
      },
    ]);
  });

  it("omits missing evidence and observations from another project", async () => {
    const other = await prisma.project.create({
      data: { workspaceId, name: "Other project" },
    });
    const baseline = await audit(BEFORE, "fired", { project: other.id });
    const checked = await audit(AFTER, "pass");
    const common = {
      projectId,
      changeSource: "audit_recheck",
      changedAt: AFTER,
      state: "waiting_crawl",
    } as const;
    await prisma.projectSeoImpactVerdict.createMany({
      data: [
        {
          ...common,
          pageUrl: PAGE,
          closingEvidence: [
            {
              rowId: "title",
              device: "mobile",
              baselineObservationId: baseline.id,
              checkedObservationId: checked.id,
            },
          ],
        },
        { ...common, pageUrl: "https://battery-sensei.app/legacy" },
      ],
    });

    const { rows } = await listAdminSeoImpactVerdicts({
      period: "all",
      state: "waiting_crawl",
      source: "audit_recheck",
    });

    expect(rows.filter((row) => row.projectId === projectId)).toMatchObject([
      { closingEvidence: null },
      { closingEvidence: null },
    ]);
  });

  it("marks the action done and tracks the page once", async () => {
    const earlier = await audit(BEFORE, "fired");
    const next = await audit(AFTER, "pass");

    await recheckSeoAudit(next.id);
    await recheckSeoAudit(next.id);

    expect(await statuses()).toMatchObject([
      {
        observationId: earlier.id,
        actionId: "1",
        status: "done",
        checkedObservationId: next.id,
        closedAt: AFTER,
      },
    ]);
    expect(await verdicts()).toMatchObject([
      {
        changeSource: "audit_recheck",
        suggestionId: null,
        pageUrl: PAGE,
        changedAt: BEFORE,
        changeEarliest: BEFORE,
        changeLatest: next.createdAt,
        recheckAuditId: next.id,
        state: "waiting_crawl",
        closingEvidence: [
          {
            observationId: earlier.id,
            actionId: "1",
            rowId: "title",
            device: "mobile",
            ruleKey: RULE_KEYS.title,
            finalUrl: PAGE,
            baselineObservationId: earlier.id,
            checkedObservationId: next.id,
          },
        ],
      },
    ]);
  });

  it("stores the comparison even with no action to update, preserving other summary fields", async () => {
    const earlier = await audit(BEFORE, "fired", { action: false });
    const next = await audit(AFTER, "pass");
    await prisma.projectSeoObservation.update({
      where: { id: next.id },
      data: { checkSummary: { issues: 0, scopeUrls: [PAGE] } },
    });

    await recheckSeoAudit(next.id);

    expect(await statuses()).toEqual([]);
    const observations = await prisma.projectSeoObservation.findMany({
      where: { projectId },
      orderBy: { observedAt: "asc" },
      select: { checkSummary: true, needsAuditRecheck: true },
    });
    expect(observations).toMatchObject([
      {
        needsAuditRecheck: false,
        checkSummary: null,
      },
      {
        needsAuditRecheck: false,
        checkSummary: {
          issues: 0,
          scopeUrls: [PAGE],
          recheck: {
            baselineId: earlier.id,
            findings: { passed: 1, stillOpen: 0, unverified: 0 },
            findingIndices: { passed: [0] },
          },
        },
      },
    ]);
  });

  it("keeps the previous full comparison after 50 unrelated page checks", async () => {
    const earlier = await audit(BEFORE, "fired", { needsAuditRecheck: false });
    const page = "https://battery-sensei.app/contact";
    await prisma.projectSeoObservation.createMany({
      data: Array.from({ length: 50 }, (_, index) => {
        const observedAt = new Date(+BEFORE + index + 1);
        return {
          projectId,
          kind: "page_check",
          source: "seo_coworker",
          sourceKey: `test:${randomUUID()}`,
          artifactHash: randomUUID(),
          observedAt,
          payload: {
            version: 1,
            kind: "page_check",
            requestId: null,
            pageUrls: [page],
            observedAt: observedAt.toISOString(),
            countryCode: "US",
            languageCode: "en",
            rulebookVersion: "r1",
            checks: [],
            keywords: [],
            competitors: [],
            findings: [],
            actions: [],
            coverage: { checked: 0, skipped: 0, failed: 0 },
            notes: [],
          },
        };
      }),
    });
    const next = await audit(AFTER, "pass");

    await recheckSeoAudit(next.id);

    expect(
      await prisma.projectSeoObservation.findUniqueOrThrow({
        where: { id: next.id },
        select: { checkSummary: true },
      }),
    ).toMatchObject({
      checkSummary: {
        recheck: {
          baselineId: earlier.id,
          findings: { passed: 1 },
          actions: { passed: 1 },
        },
      },
    });
  });

  it("changes nothing for an older audit that was not accepted for recheck", async () => {
    await audit(BEFORE, "fired");
    await audit(AFTER, "pass", { needsAuditRecheck: false });
    const late = await audit(new Date("2026-11-05T09:00:00.000Z"), "pass", {
      needsAuditRecheck: false,
    });

    await recheckSeoAudit(late.id);

    expect(await statuses()).toEqual([]);
    expect(await verdicts()).toEqual([]);
  });

  it("records the first passing audit when a second pass rechecks first", async () => {
    const earlier = await audit(BEFORE, "fired");
    const firstPass = await audit(new Date("2026-11-05T09:00:00.000Z"), "pass");
    const next = await audit(AFTER, "pass");

    await recheckSeoAudit(next.id);
    await recheckSeoAudit(firstPass.id);

    expect(await statuses()).toMatchObject([
      {
        observationId: earlier.id,
        status: "done",
        checkedObservationId: firstPass.id,
      },
    ]);
    expect(await verdicts()).toMatchObject([{ recheckAuditId: firstPass.id }]);
  });

  it("leaves the page to Cuso's own record of a change in the span", async () => {
    await audit(BEFORE, "fired");
    const next = await audit(AFTER, "pass");
    await prisma.projectSeoImpactVerdict.create({
      data: {
        projectId,
        changeSource: "cuso_done",
        changedAt: new Date("2026-11-04T09:00:00.000Z"),
        pageUrl: PAGE,
      },
    });

    await recheckSeoAudit(next.id);

    expect(await statuses()).toMatchObject([{ status: "done" }]);
    expect(await verdicts()).toMatchObject([{ changeSource: "cuso_done" }]);
  });

  it("tracks no page while impact tracking is off", async () => {
    env.SEO_IMPACT_TRACKING_ENABLED = false;
    await audit(BEFORE, "fired");
    const next = await audit(AFTER, "pass");

    await recheckSeoAudit(next.id);

    expect(await statuses()).toMatchObject([{ status: "done" }]);
    expect(await verdicts()).toEqual([]);
  });
  it("leaves the page to a done Cuso suggestion the impact tick has not recorded yet", async () => {
    await audit(BEFORE, "fired");
    const next = await audit(AFTER, "pass");
    await prisma.projectSeoSuggestion.create({
      data: {
        projectId,
        kind: "page_change",
        key: "title:pricing",
        source: "cuso",
        title: "Name the app in the title",
        pageUrl: PAGE,
        why: "Searchers look for it by name.",
        body: "Put the app name first.",
        evidence: [],
        status: "done",
        doneAt: new Date("2026-11-04T09:00:00.000Z"),
      },
    });

    await recheckSeoAudit(next.id);

    expect(await statuses()).toMatchObject([{ status: "done" }]);
    expect(await verdicts()).toEqual([]);
  });

  it("keeps each rule a partial recheck closed until the action is done", async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9));
    const earlier = await audit(day(1), [
      ["title", "fired"],
      ["description", "fired"],
      ["heading", "fired"],
    ]);
    const steps: Array<Array<[string, Result]>> = [
      [
        ["title", "pass"],
        ["description", "fired"],
        ["heading", "fired"],
      ],
      [
        ["title", "pass"],
        ["description", "pass"],
        ["heading", "fired"],
      ],
      [
        ["title", "pass"],
        ["description", "pass"],
        ["heading", "pass"],
      ],
    ];
    for (const [index, rows] of steps.entries()) {
      const next = await audit(day(index + 2), rows, { action: false });
      await recheckSeoAudit(next.id);
    }

    expect(await statuses()).toMatchObject([
      { observationId: earlier.id, status: "done" },
    ]);
    expect(await verdicts()).toMatchObject([{ changedAt: day(1) }]);
  });
});
