/**
 * Core's side of seo-bot's audit page discovery. The fixture is seo-bot's
 * test/fixtures/derived-audit-discovery.json (masumi-network/seo-bot#681): Core
 * must read the lists it names and send them in its exact input shape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { seoDerivedInputSchema } from "@/schemas/seo-derived.schema";
import { seoPageDiscoverySchema } from "@/schemas/seo-page-discovery.schema";
import fixture from "@/test-fixtures/seo-derived-audit-discovery.json";

import {
  AUDIT_DISCOVERY_INPUT_BUDGET,
  auditDiscoveryDerivedInput,
  auditPropertyEvidence,
} from "./seo-derived-audit-discovery";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/prisma", () => ({
  default: { projectSeoDerivation: { findFirst } },
}));

const env = getEnv();
const previous = env.SEO_DERIVED_DISPATCH_ENABLED;
const actor = { owner: { kind: "project", id: "project-1" } } as SeoActor;
const audit = { taskId: "task-1", pageDiscovery: true };
const { schema, feed, derivationId, brandNames, ...read } = fixture.input;
const query = {
  propertyId: fixture.input.property,
  from: fixture.input.period.from,
  to: fixture.input.period.to,
};
type Args = Record<string, unknown>;

/** Search Console as seo-bot's fixture saw it. */
const searchConsole = vi.fn(async (args: Args) => {
  const { pages, queries } = fixture.input;
  const list =
    args.start_date === fixture.input.recent.from
      ? pages.recent
      : args.start_date === fixture.input.previous.from
        ? pages.previous
        : pages.period;
  const rows = (args.dimensions as string[]).includes("query")
    ? queries.rows.map(({ query, pageUrl, averagePosition, ...figures }) => ({
        keys: [query, pageUrl],
        ...figures,
        position: averagePosition,
      }))
    : // A one-page read (the legacy evidence check) finds that page alone.
      list.rows
        .filter(
          ({ pageUrl }) =>
            !args.dimension_filter_groups ||
            JSON.stringify(args.dimension_filter_groups).includes(
              JSON.stringify(pageUrl),
            ),
        )
        .map(({ pageUrl, ...figures }) => ({ keys: [pageUrl], ...figures }));
  return { responseAggregationType: "byPage", rows };
});

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const longUrl = (index: number) =>
  `https://shop.example/products/${"x".repeat(2_000)}-${index}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(fixture.input.observedAt));
  env.SEO_DERIVED_DISPATCH_ENABLED = true;
  findFirst.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  env.SEO_DERIVED_DISPATCH_ENABLED = previous;
});

describe("seo-bot audit discovery input", () => {
  it("reads the four lists seo-bot screens, 5000 rows each, and keeps the stored discovery", async () => {
    const evidence = auditPropertyEvidence(actor, audit);

    expect(await evidence.read(query, searchConsole)).toEqual({});
    expect(searchConsole).toHaveBeenCalledTimes(4);
    for (const [args] of searchConsole.mock.calls)
      expect(args).toMatchObject({ row_limit: 5_000, data_state: "final" });
    expect(evidence.discoveryRead).toEqual(read);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          feed: "audit_discovery",
          observation: {
            projectId: "project-1",
            auditId: null,
            sourceKey: "audit-search-console:task-1",
          },
        },
      }),
    );
  });

  it("builds seo-bot's fixture input from those lists", () => {
    const input = auditDiscoveryDerivedInput(derivationId, read, brandNames);

    expect(input).toEqual(fixture.input);
    expect(seoDerivedInputSchema.parse(input)).toEqual(fixture.input);
  });

  it("reads nothing while the derivation waits for seo-bot", async () => {
    findFirst.mockResolvedValue({ state: "pending", attempts: 1 });
    const evidence = auditPropertyEvidence(actor, audit);
    const discovery = seoPageDiscoverySchema.parse(fixture.result.discovery);

    expect(
      await evidence.read(query, searchConsole, {
        auditPageDiscovery: discovery,
      }),
    ).toEqual({ auditPageDiscovery: discovery });
    expect(searchConsole).not.toHaveBeenCalled();
    expect(evidence.discoveryRead).toBeUndefined();
  });

  it("waits for the last claim while its lease runs, and reads again after it", async () => {
    const lease = Date.parse(fixture.input.observedAt) + 60_000;
    findFirst.mockResolvedValue({
      state: "pending",
      attempts: 3,
      claimedUntil: new Date(lease),
    });

    await auditPropertyEvidence(actor, audit).read(query, searchConsole);
    expect(searchConsole).not.toHaveBeenCalled();
    vi.setSystemTime(lease + 1);
    const evidence = auditPropertyEvidence(actor, audit);
    await evidence.read(query, searchConsole);
    expect(searchConsole).toHaveBeenCalledTimes(4);
    expect(evidence.discoveryRead).toBeDefined();
  });

  it("screens the pages in Core while the dispatch is off", async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = false;
    const evidence = auditPropertyEvidence(actor, audit);

    const { auditPageDiscovery } = await evidence.read(query, searchConsole);

    expect(findFirst).not.toHaveBeenCalled();
    expect(evidence.discoveryRead).toBeUndefined();
    expect(auditPageDiscovery?.pages.length).toBeGreaterThan(0);
    for (const [args] of searchConsole.mock.calls)
      expect(args.row_limit).toBeLessThanOrEqual(400);
  });

  it("reads a page list longer than 24 MiB that the row schema accepts, and trims it into the input", async () => {
    // 5,000 rows of 4,000-character URLs at two UTF-8 bytes a character: about 40 MB.
    const rows = Array.from({ length: 5_000 }, (_, index) => ({
      pageUrl: `https://shop.example/${"é".repeat(4_000)}-${index}`,
      clicks: 1,
      impressions: 2,
    }));
    const large = vi.fn(async (args: Args) =>
      args.start_date === query.from &&
      !(args.dimensions as string[]).includes("query")
        ? {
            responseAggregationType: "byPage",
            rows: rows.map(({ pageUrl, ...figures }) => ({
              keys: [pageUrl],
              ...figures,
            })),
          }
        : searchConsole(args),
    );
    expect(
      bytes(await large({ start_date: query.from, dimensions: ["page"] })),
    ).toBeGreaterThan(24 * 1024 * 1024);
    const evidence = auditPropertyEvidence(actor, audit);

    await evidence.read(query, large);

    expect(evidence.discoveryRead?.pages.period.rows).toHaveLength(5_000);
    const input = auditDiscoveryDerivedInput(
      derivationId,
      evidence.discoveryRead!,
    );
    expect(bytes(input)).toBeLessThanOrEqual(AUDIT_DISCOVERY_INPUT_BUDGET);
    expect(input.pages.period.truncated).toBe(true);
    expect(seoDerivedInputSchema.safeParse(input).success).toBe(true);
  });

  it("drops query rows from the end first when the input is too large", () => {
    const rows = Array.from({ length: 5_000 }, (_, index) => ({
      ...fixture.input.queries.rows[0],
      query: `kettle ${index}`,
      pageUrl: longUrl(index),
    }));
    const input = auditDiscoveryDerivedInput(derivationId, {
      ...read,
      queries: { rows, truncated: false },
    });

    expect(bytes(input)).toBeLessThanOrEqual(AUDIT_DISCOVERY_INPUT_BUDGET);
    expect(input.queries?.truncated).toBe(true);
    expect(input.queries?.rows).toEqual(
      rows.slice(0, input.queries?.rows.length),
    );
    expect(input.queries?.rows.length).toBeGreaterThan(1_000);
    expect(input.pages).toEqual(read.pages);
    expect(seoDerivedInputSchema.safeParse(input).success).toBe(true);
  });

  it("then drops rows from the end of the longest page list", () => {
    const rows = Array.from({ length: 5_000 }, (_, index) => ({
      pageUrl: longUrl(index),
      clicks: 0,
      impressions: 1,
    }));
    const input = auditDiscoveryDerivedInput(derivationId, {
      ...read,
      pages: { ...read.pages, previous: { rows, truncated: false } },
      queries: null,
    });

    expect(bytes(input)).toBeLessThanOrEqual(AUDIT_DISCOVERY_INPUT_BUDGET);
    expect(input.pages.previous?.truncated).toBe(true);
    expect(input.pages.previous?.rows).toEqual(
      rows.slice(0, input.pages.previous?.rows.length),
    );
    expect(input.pages.period).toEqual(read.pages.period);
    expect(input.pages.recent).toEqual(read.pages.recent);
    expect(seoDerivedInputSchema.safeParse(input).success).toBe(true);
  });
});
