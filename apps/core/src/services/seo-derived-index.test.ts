/**
 * Core's side of seo-bot's URL Inspection feed. The fixture is seo-bot's
 * test/fixtures/derived-index.json (masumi-network/seo-bot#680).
 */
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import { nativeSeoMetricsSchema } from "@/schemas/project-seo-native-metrics.schema";
import {
  seoDerivedIndexInputSchema,
  seoDerivedIndexPageSchema,
  seoDerivedIndexResultSchema,
  seoDerivedInputSchema,
} from "@/schemas/seo-derived.schema";
import fixture from "@/test-fixtures/seo-derived-index.json";

import {
  projectSeoMetricsRow,
  type SeoMetricsProjection,
} from "./project-seo-metrics-projection";
import {
  indexDerivedInput,
  queueIndexInspectionDerivation,
} from "./seo-derived-index";

const env = getEnv();
const previous = env.SEO_DERIVED_DISPATCH_ENABLED;
beforeEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = true;
});
afterEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = previous;
});

const at = fixture.input.observedAt;
const data = nativeSeoMetricsSchema.parse({
  provider: "search_console",
  propertyId: "sc-domain:shop.example",
  pageUrls: fixture.input.pages.map((page) => page.pageUrl),
  channel: "organic",
  from: "2026-11-12",
  to: "2026-12-09",
  timeZone: "UTC",
  observedAt: at,
  coverage: "partial",
  notes: [],
  metrics: [],
  indexedPages: fixture.input.pages,
});
const row: ProjectSeoObservation = {
  id: "sync",
  projectId: "project",
  auditId: null,
  kind: "metrics",
  source: "search_console",
  sourceKey: "sync",
  sourceTaskId: null,
  sourceFileId: null,
  ownerId: "owner",
  visibility: "PRIVATE",
  pageIds: ["page"],
  scopeVersion: 1,
  artifactHash: "a".repeat(64),
  observedAt: new Date(at),
  createdAt: new Date(at),
  checkSummary: null,
  needsAuditRecheck: false,
  payload: data,
};
/** The index sources of the sync, with the derivation when one is given. */
function indexSources(derived?: SeoMetricsProjection["derived"]) {
  const out: SeoMetricsProjection = {
    metrics: [],
    collections: new Map(),
    searchSources: [],
    landingSources: [],
    indexSources: [],
    landing: {} as SeoMetricsProjection["landing"],
    seenGroups: new Set(),
    ...(derived && { derived }),
  };
  projectSeoMetricsRow(row, {}, new Set(), out);
  return out.indexSources.flatMap((source) => source.pages);
}
function client() {
  return {
    projectSeoDerivation: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
  } as unknown as Prisma.TransactionClient & {
    projectSeoDerivation: { create: ReturnType<typeof vi.fn> };
  };
}

describe("index inspection derivation", () => {
  it("sends seo-bot's fixture input: the sync's stored inspections as stored", () => {
    const input = indexDerivedInput(fixture.input.derivationId, data);
    expect(input).toEqual(fixture.input);
    expect(seoDerivedInputSchema.parse(input)).toEqual(fixture.input);
  });

  it("attaches each stored page assessment to its inspection, and only to it", () => {
    const result = seoDerivedIndexResultSchema.parse(fixture.result);
    const input = seoDerivedIndexInputSchema.parse(fixture.input);
    const pages = indexSources({
      indexDerivations: new Map([[row.id, { input, result }]]),
    });
    expect(pages.map((page) => page.derived)).toEqual(
      fixture.result.pages.map((page) => seoDerivedIndexPageSchema.parse(page)),
    );
    expect(pages.map((page) => page.derived?.fine)).toEqual([
      true,
      false,
      true,
    ]);
    // A result whose pages do not line up is read the old way.
    const shifted = { ...result, pages: [...result.pages].reverse() };
    expect(
      indexSources({
        indexDerivations: new Map([[row.id, { input, result: shifted }]]),
      })
        .filter((page) => page.derived)
        .map((page) => page.pageUrl),
    ).toEqual([fixture.input.pages[1]?.pageUrl]);
    // Inspections replaced since the result was made read the old way.
    const resent = { ...input, pages: input.pages.slice(1) };
    expect(
      indexSources({
        indexDerivations: new Map([[row.id, { input: resent, result }]]),
      }).filter((page) => page.derived),
    ).toEqual([]);
  });

  it("queues nothing while the dispatch is off, and pages carry no derived assessment", async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = false;
    const off = client();
    await queueIndexInspectionDerivation(off, row.id, data);
    expect(off.projectSeoDerivation.create).not.toHaveBeenCalled();
    expect(indexSources().every((page) => !("derived" in page))).toBe(true);
  });

  it("queues the sync's inspections while the dispatch is on, and nothing for a sync that inspected none", async () => {
    const on = client();
    await queueIndexInspectionDerivation(on, row.id, data);
    expect(on.projectSeoDerivation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        observationId: row.id,
        feed: "index_inspection",
        state: "pending",
        input: expect.objectContaining({ pages: fixture.input.pages }),
      }),
    });
    const none = client();
    await queueIndexInspectionDerivation(none, row.id, {
      ...data,
      indexedPages: [],
    });
    expect(none.projectSeoDerivation.create).not.toHaveBeenCalled();
  });
});
