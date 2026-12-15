/**
 * Core's side of seo-bot's site evidence feed. The fixture is seo-bot's
 * test/fixtures/derived-site-evidence.json (masumi-network/seo-bot#680): Core
 * must build its exact input from the stored rows, and show its result.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import {
  seoDerivedInputSchema,
  seoDerivedResultSchema,
  seoDerivedSiteEvidenceInputSchema,
  seoDerivedSiteEvidenceResultSchema,
} from "@/schemas/seo-derived.schema";
import type { SeoSiteEvidence } from "@/schemas/seo-site-evidence.schema";
import { expectCoreLog } from "@/test/core-log";
import fixture from "@/test-fixtures/seo-derived-site-evidence.json";

import { projectSiteEvidence } from "./project-seo-site-evidence";
import {
  queueSiteEvidenceDerivation,
  siteEvidenceDerivedInput,
  trimSiteEvidenceInput,
} from "./seo-derived-site-evidence";

const env = getEnv();
const previous = env.SEO_DERIVED_DISPATCH_ENABLED;
beforeEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = true;
});
afterEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = previous;
});

const home = "https://shop.example/";
const descaling = "https://shop.example/guides/descaling";
const tea = "https://shop.example/guides/tea";
const kettle = "https://shop.example/products/kettle";
const oldKettle = "https://shop.example/products/old-kettle";
const kettle2 = "https://shop.example/products/kettle-2";
const sitemap = "https://shop.example/sitemap.xml";
const sampledPages = fixture.input.sampledPages;
const hash = "c".repeat(64);

function row(
  at: string,
  overrides: Partial<ProjectSeoObservation> = {},
): ProjectSeoObservation {
  return {
    id: `row-${at}`,
    sourceTaskId: "task-now",
    projectId: "project",
    auditId: null,
    sourceKey: `task-site-evidence:${at}`,
    kind: "site_evidence",
    source: "seo_worker",
    ownerId: "owner",
    visibility: "PRIVATE",
    pageIds: ["kettle"],
    scopeVersion: 1,
    sourceFileId: null,
    artifactHash: hash,
    createdAt: new Date(at),
    observedAt: new Date(at),
    checkSummary: null,
    needsAuditRecheck: false,
    payload: null,
    ...overrides,
  };
}
const link = (sourceUrl: string, targetUrl: string, content = true) => ({
  sourceUrl,
  targetUrl,
  sourceKind: "link" as const,
  location: content ? ("content" as const) : ("template" as const),
});
/** An earlier reading of the same sample that listed the kettle only. */
function earlier(at: string, donors: string[]) {
  const evidence: SeoSiteEvidence = {
    version: 1,
    complete: true,
    sampledPages,
    observations: donors.map((donor) => link(donor, kettle)),
  };
  return row(at, {
    sourceTaskId: `task-${at}`,
    payload: { auditPageUrl: kettle, targetUrls: [kettle], evidence },
  });
}
const current = row(fixture.input.observedAt, {
  payload: {
    auditPageUrl: kettle,
    targetUrls: [oldKettle, kettle, kettle2],
    evidence: {
      version: 1,
      complete: true,
      sampledPages,
      observations: [
        link(descaling, oldKettle),
        link(home, kettle, false),
        {
          sourceUrl: sitemap,
          targetUrl: oldKettle,
          sourceKind: "sitemap",
          location: "sitemap",
        },
      ],
      responses: [
        { pageUrl: oldKettle, status: 404 },
        { pageUrl: kettle, status: 200 },
        { pageUrl: kettle2, status: 200 },
      ],
    } satisfies SeoSiteEvidence,
  },
});
const inspection = (
  pageUrl: string,
  verdict: string,
  coverageState: string,
) => ({
  pageUrl,
  verdict,
  coverageState,
  robotsTxtState: null,
  lastCrawlTime: null,
  googleCanonical: kettle,
  userCanonical: null,
  indexingState: null,
  pageFetchState: null,
});
const receipt = row(fixture.input.observedAt, {
  id: "receipt",
  kind: "index_inspection",
  source: "search_console",
  payload: {
    contextFingerprint: hash,
    propertyId: "sc-domain:shop.example",
    receipt: {
      version: 1,
      taskId: "task-now",
      checkedAt: fixture.input.observedAt,
      auditPageUrl: kettle,
      receiptHash: hash,
      status: "available",
      pages: [
        inspection(kettle, "PASS", "Submitted and indexed"),
        inspection(
          kettle2,
          "NEUTRAL",
          "Duplicate, Google chose different canonical than user",
        ),
      ],
    },
  },
});
/** Newest first, as the builder reads them; one of another sample is left out. */
const history = [
  earlier("2026-12-08T17:30:00.000Z", [home, descaling]),
  row("2026-12-08T12:00:00.000Z", {
    payload: {
      auditPageUrl: kettle,
      targetUrls: [kettle],
      evidence: {
        version: 1,
        complete: true,
        sampledPages: [home],
        observations: [],
      },
    },
  }),
  earlier("2026-12-08T09:00:00.000Z", [home, descaling]),
  earlier("2026-12-07T09:00:00.000Z", [home, descaling, tea]),
];
const client = (rows = history) =>
  ({
    projectSeoObservation: {
      findFirst: vi.fn(async () => receipt),
      findMany: vi.fn(async () => rows),
    },
    projectSeoDerivation: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
  }) as unknown as Prisma.TransactionClient & {
    projectSeoDerivation: { create: ReturnType<typeof vi.fn> };
  };
const audit = row(fixture.input.observedAt, {
  id: "audit",
  ownerId: null,
  kind: "audit_full",
  source: "seo_worker",
  payload: {
    version: 1,
    kind: "audit_full",
    requestId: null,
    pageUrls: [kettle],
    observedAt: fixture.input.observedAt,
    countryCode: "US",
    languageCode: "en",
    rulebookVersion: "v1",
    checks: [],
    keywords: [],
    competitors: [],
    findings: [],
    actions: [],
    coverage: { checked: 0, skipped: 0, failed: 0 },
    notes: [],
  },
});

describe("site evidence derivation", () => {
  it("sends seo-bot's fixture input from the stored evidence, receipt and same-sample history", async () => {
    const input = await siteEvidenceDerivedInput(
      client(),
      fixture.input.derivationId,
      current,
    );
    expect(input).toEqual(fixture.input);
    expect(seoDerivedInputSchema.parse(input)).toEqual(fixture.input);
  });

  it("shows the stored status, action and trend in place of Core's own", () => {
    const result = seoDerivedSiteEvidenceResultSchema.parse(fixture.result);
    expect(seoDerivedResultSchema.parse(fixture.result)).toEqual(result);
    const sent = seoDerivedSiteEvidenceInputSchema.parse(fixture.input);
    const shown = (stored?: typeof result, input = sent) =>
      projectSiteEvidence(
        {
          observations: [audit, current, receipt],
          ...(stored && {
            siteEvidenceDerivations: new Map([
              [current.id, { input, result: stored }],
            ]),
          }),
        },
        new Set([kettle]),
        {},
      ).siteEvidence?.targets;
    expect(shown(result)).toMatchObject(
      result.targets.map(({ targetUrl, status, action, ...rest }) => ({
        targetUrl,
        status,
        action,
        ...("trend" in rest && { trend: rest.trend }),
      })),
    );
    const edited = {
      ...result,
      targets: result.targets.map((target) => ({
        ...target,
        action: `Stored: ${target.targetUrl}`,
      })),
    };
    expect(shown(edited)?.map((target) => target.action)).toEqual(
      edited.targets.map((target) => target.action),
    );
    // Links and Google's provenance stay Core's.
    expect(shown(edited)?.[0]).toMatchObject({
      donorUrls: [descaling],
      sitemapUrls: [sitemap],
      httpStatus: 404,
    });
    // A result for other targets is read the old way.
    const other = {
      ...edited,
      targets: edited.targets.map((target) => ({
        ...target,
        targetUrl: tea,
      })),
    };
    expect(shown(other)?.[0]?.action).not.toBe(edited.targets[0]?.action);
    // A target whose response or Google answer changed since it was sent is read the old way.
    const changed = {
      ...sent,
      targets: sent.targets.map((target, index) =>
        index === 0 ? { ...target, response: { status: 200 } } : target,
      ),
    };
    expect(shown(edited, changed)?.map((target) => target.action)).toEqual([
      shown()?.[0]?.action,
      ...edited.targets.slice(1).map((target) => target.action),
    ]);
  });

  it("keeps the last reading of each of the newest three days when many readings exceed the limit", async () => {
    const tuesday = Array.from({ length: 20 }, (_, index) =>
      earlier(`2026-12-02T${String(index).padStart(2, "0")}:00:00.000Z`, [
        home,
        descaling,
      ]),
    );
    const rows = [
      earlier("2026-12-03T09:00:00.000Z", [home]),
      ...tuesday.reverse(),
      earlier("2026-12-01T09:00:00.000Z", [home, descaling, tea]),
    ];
    const input = await siteEvidenceDerivedInput(
      client(rows),
      fixture.input.derivationId,
      current,
    );
    const readings = input?.targets[1]?.earlier ?? [];
    expect(readings).toHaveLength(20);
    expect(readings[0]?.at).toBe("2026-12-01T09:00:00.000Z");
    expect(readings.at(-2)?.at).toBe("2026-12-02T19:00:00.000Z");
    expect(readings.at(-1)?.at).toBe("2026-12-03T09:00:00.000Z");
  });

  it("keeps the newest reading of each of the last three days, then drops earlier readings last target first", async () => {
    const input = (await siteEvidenceDerivedInput(
      client(),
      fixture.input.derivationId,
      current,
    ))!;
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const kettleAt = (value: typeof input) =>
      value.targets[1]?.earlier?.map((reading) => reading.at);
    const daily = trimSiteEvidenceInput(input, bytes(input) - 1);
    expect(kettleAt(daily)).toEqual([
      "2026-12-07T09:00:00.000Z",
      "2026-12-08T17:30:00.000Z",
    ]);
    const bare = trimSiteEvidenceInput(input, bytes(daily) - 1);
    expect(bare.targets.every((target) => !target.earlier)).toBe(true);
    expect(trimSiteEvidenceInput(input)).toEqual(input);
  });

  it("reads the newest same-sample readings when more than the read limit of other and larger samples follow them, also when a sampled URL is spelled another way", async () => {
    type JsonFilter = {
      path: string[];
      equals?: unknown;
      array_contains?: unknown[];
    };
    const valueAt = (payload: unknown, path: string[]) =>
      path.reduce<unknown>(
        (value, step) => (value as Record<string, unknown> | null)?.[step],
        payload,
      );
    const holds = (payload: unknown, filter: JsonFilter) => {
      const value = valueAt(payload, filter.path);
      return filter.array_contains
        ? Array.isArray(value) &&
            filter.array_contains.every((item) => value.includes(item))
        : isDeepStrictEqual(value, filter.equals);
    };
    // Every other one a larger sample that holds this one: containment alone would match it.
    const otherSample = Array.from({ length: 250 }, (_, index) =>
      row(new Date(Date.UTC(2026, 11, 8, 12, 0, index)).toISOString(), {
        payload: {
          auditPageUrl: kettle,
          targetUrls: [kettle],
          evidence: {
            version: 1,
            complete: true,
            sampledPages: index % 2 ? [...sampledPages, tea] : [home],
            observations: [],
          },
        },
      }),
    ).reverse();
    // The same sample, its host spelled in capitals: the same page keys.
    const respelled = earlier("2026-12-07T09:00:00.000Z", [home]);
    const respelledPayload = respelled.payload as {
      evidence: SeoSiteEvidence;
    };
    respelledPayload.evidence.sampledPages = sampledPages.map((url) =>
      url.replace("https://shop.example/", "https://SHOP.example/"),
    );
    expect(respelledPayload.evidence.sampledPages).not.toEqual(sampledPages);
    const rows = [...otherSample, respelled];
    const database = client(rows);
    // A store that applies the query's JSON filters and limit, newest first.
    database.projectSeoObservation.findMany = vi.fn(
      async ({
        where,
        take,
        cursor,
        skip = 0,
      }: {
        where?: { payload?: JsonFilter; AND?: { payload?: JsonFilter }[] };
        take?: number;
        cursor?: { id: string };
        skip?: number;
      }) => {
        const filters = [
          where?.payload,
          ...[where?.AND ?? []].flat().map((part) => part.payload),
        ].filter(Boolean) as JsonFilter[];
        const matching = rows.filter((past) =>
          filters.every((filter) => holds(past.payload, filter)),
        );
        const from = cursor
          ? matching.findIndex((past) => past.id === cursor.id) + skip
          : 0;
        return matching.slice(
          from,
          take === undefined ? undefined : from + take,
        );
      },
    ) as never;

    const input = await siteEvidenceDerivedInput(
      database,
      fixture.input.derivationId,
      current,
    );
    // A later page starts after its cursor row, or that row is read twice.
    expect(database.projectSeoObservation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: expect.anything(), skip: 1 }),
    );

    expect(input?.targets[1]?.earlier).toEqual([
      { at: "2026-12-07T09:00:00.000Z", donorUrls: [home] },
    ]);
  });

  it("fails an evidence whose input stays over the budget without earlier readings, and logs it", async () => {
    // A stored URL may hold control characters; JSON spells each in six bytes.
    const long = (path: string) =>
      `https://shop.example/${path}/${"\u0001".repeat(4000)}`;
    const donors = Array.from({ length: 10 }, (_, i) => long(`donor-${i}`));
    const targets = Array.from({ length: 10 }, (_, i) => long(`target-${i}`));
    const huge = row(fixture.input.observedAt, {
      payload: {
        auditPageUrl: targets[0],
        targetUrls: targets,
        evidence: {
          version: 1,
          complete: true,
          sampledPages: donors,
          observations: targets.flatMap((target) =>
            donors.map((donor) => link(donor, target)),
          ),
        } satisfies SeoSiteEvidence,
      },
    });
    const queued = client([]);
    expectCoreLog("warn", "Site evidence is too large for seo-bot");

    await queueSiteEvidenceDerivation(queued, huge);

    expect(queued.projectSeoDerivation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        observationId: huge.id,
        state: "failed",
        reason: "input_invalid",
      }),
    });
  });

  it("queues nothing while the dispatch is off, and Core computes as before", async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = false;
    const off = client();
    await queueSiteEvidenceDerivation(off, current);
    expect(off.projectSeoDerivation.create).not.toHaveBeenCalled();
    const targets = projectSiteEvidence(
      { observations: [audit, current, receipt] },
      new Set([kettle]),
      {},
    ).siteEvidence?.targets;
    // Core's legacy rules, without the history the loaded rows lack: no trend.
    expect(
      targets?.map((target) => [target.status, "trend" in target]),
    ).toEqual([
      ["fix_link", false],
      ["strengthen_links", false],
      ["review", false],
    ]);
  });

  it("queues the fixture input while the dispatch is on", async () => {
    const on = client();
    await queueSiteEvidenceDerivation(on, current);
    expect(on.projectSeoDerivation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        observationId: current.id,
        feed: "site_evidence",
        state: "pending",
        input: expect.objectContaining({
          targets: fixture.input.targets,
        }),
      }),
    });
  });
});
