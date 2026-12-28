/**
 * The Search Console derivation queue against PostgreSQL: Core queues a stored
 * sync, the global SEO worker claims it and posts seo-bot's result, and reads
 * show the stored result. The fixture is seo-bot's
 * test/fixtures/derived-search-console.json (masumi-network/seo-bot#679); the
 * audit one is test/fixtures/derived-audit-discovery.json (masumi-network/seo-bot#681).
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/seo-derived.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import {
  type SeoDerivedSearchConsoleResult,
  seoDerivedResultSchema,
  seoDerivedSearchConsoleResultSchema,
} from "@/schemas/seo-derived.schema";
import {
  type SeoPageDiscovery,
  seoPageDiscoverySchema,
} from "@/schemas/seo-page-discovery.schema";
import audit from "@/test-fixtures/seo-derived-audit-discovery.json";
import fixture from "@/test-fixtures/seo-derived-search-console.json";
import { connectionVersion } from "./seo-connections.service";
import { queueAuditDiscoveryDerivation } from "./seo-derived-audit-discovery";
import {
  claimSeoDerived as claimSeoDerivedForVendor,
  queueSearchConsoleDerivation,
  recordSeoDerivedResult as recordSeoDerivedResultForVendor,
  SEO_DERIVED_CLAIM_MS,
} from "./seo-derived-claims";
import {
  findDerivedOpportunity,
  loadSearchDerivations,
} from "./seo-derived-reads";

const vendorId = randomUUID();
const claimSeoDerived = claimSeoDerivedForVendor.bind(null, vendorId);
const recordSeoDerivedResult = recordSeoDerivedResultForVendor.bind(
  null,
  vendorId,
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const env = getEnv();
const previous = env.SEO_DERIVED_DISPATCH_ENABLED;
const NOW = new Date("2026-11-30T09:00:00.000Z");
const later = (claims: number) =>
  new Date(NOW.getTime() + claims * (SEO_DERIVED_CLAIM_MS + 1));
const FEEDS = ["search_console"];
const created: string[] = [];
const composioAccountId = randomUUID(),
  entityId = randomUUID(),
  connectionId = randomUUID();
const userId = randomUUID(),
  organizationId = randomUUID(),
  workspaceId = randomUUID(),
  projectId = randomUUID();

/** The stored sync seo-bot's fixture input was built from. */
function payload(
  extra: { pageUrls?: string[]; observedAt?: string } = {},
): NativeSeoMetrics {
  const series = (key: "clicks" | "impressions" | "position") =>
    fixture.input.daily.map((day) => ({ date: day.date, value: day[key] }));
  return {
    provider: "search_console",
    propertyId: fixture.input.property,
    pageUrls: extra.pageUrls ?? ["https://shop.example/products/kettle"],
    channel: "organic",
    from: fixture.input.from,
    to: fixture.input.to,
    timeZone: fixture.input.timeZone,
    observedAt: extra.observedAt ?? fixture.input.observedAt,
    coverage: "complete",
    notes: [],
    metrics: [
      {
        key: "clicks",
        label: "Clicks",
        unit: "count",
        value: 1,
        points: series("clicks"),
      },
      {
        key: "impressions",
        label: "Impressions",
        unit: "count",
        value: 1,
        points: series("impressions"),
      },
      {
        key: "position",
        label: "Position",
        unit: "position",
        value: 1,
        points: series("position"),
      },
    ],
    queries: { rowLimit: 250, truncated: false, rows: fixture.input.rows },
  } as NativeSeoMetrics;
}

/** One stored sync, queued as Core queues it after the write. */
async function sync(data = payload(), observedAt = NOW) {
  const row = await prisma.projectSeoObservation.create({
    data: {
      projectId,
      ownerId: userId,
      kind: "metrics",
      source: "search_console",
      sourceKey: `test:${randomUUID()}`,
      artifactHash: randomUUID(),
      payload: data,
      observedAt,
    },
  });
  created.push(row.id);
  await queueSearchConsoleDerivation(
    prisma,
    row.id,
    data,
    fixture.input.brandNames,
  );
  return row;
}

const derivationOf = (observationId: string) =>
  prisma.projectSeoDerivation.findFirstOrThrow({ where: { observationId } });

function resultFor(derivationId: string): SeoDerivedSearchConsoleResult {
  return seoDerivedSearchConsoleResultSchema.parse({
    ...fixture.result,
    derivationId,
  });
}

/** Claims the one queued derivation and posts seo-bot's result. */
async function derive(observationId: string) {
  const claim = await claimSeoDerived(FEEDS, NOW);
  if (!claim) throw new Error("No claim");
  const { id } = await derivationOf(observationId);
  await recordSeoDerivedResult(claim.claimId, resultFor(id), NOW);
  return id;
}

const discovery = seoPageDiscoverySchema.parse(audit.result.discovery);

/** One audit's stored sync, its page discovery queued as Core queues it after the write. */
async function auditSync(
  auditPageDiscovery?: SeoPageDiscovery,
  auditId?: string,
) {
  const owner = auditId ? { auditId } : { projectId };
  const taskId = randomUUID();
  await prisma.projectSeoAnalysis.create({
    data: {
      ...owner,
      taskId,
      requestedBy: userId,
      requestHash: randomUUID(),
      idempotencyKey: randomUUID(),
      kind: "audit_full",
      request: {
        searchConsoleAccess: {
          propertyId: audit.input.property,
          includePageDiscovery: true,
          connectionVersion: connectionVersion({
            composioAccountId,
            entityId,
            connectionRevision: `native:${connectionId}:0`,
          }),
        },
      },
    },
  });
  const row = await prisma.projectSeoObservation.create({
    data: {
      ...owner,
      ownerId: userId,
      sourceTaskId: taskId,
      kind: "audit_search_performance",
      source: "search_console",
      sourceKey: `audit-search-console:${taskId}`,
      artifactHash: randomUUID(),
      payload: {
        ...payload(),
        ...(auditPageDiscovery && { auditPageDiscovery }),
      },
      observedAt: NOW,
    },
  });
  created.push(row.id);
  const { schema, feed, derivationId, brandNames, ...read } = audit.input;
  await queueAuditDiscoveryDerivation(prisma, row.id, read, brandNames);
  return row;
}

/** Claims the one queued audit discovery and posts seo-bot's result. */
async function discover(observationId: string, result = discovery) {
  const claim = await claimSeoDerived(["audit_discovery"], NOW);
  if (!claim) throw new Error("No claim");
  const { id } = await derivationOf(observationId);
  const receipt = await recordSeoDerivedResult(
    claim.claimId,
    seoDerivedResultSchema.parse({
      ...audit.result,
      derivationId: id,
      discovery: result,
    }),
    NOW,
  );
  const { payload, artifactHash } =
    await prisma.projectSeoObservation.findUniqueOrThrow({
      where: { id: observationId },
    });
  return { id, receipt, payload: payload as NativeSeoMetrics, artifactHash };
}

describe.skipIf(!enabled)("SEO derivation queue against PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Ada Owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        slug: organizationId,
        name: "shop.example",
        workspace: { create: { id: workspaceId } },
        members: {
          create: { userId, role: "owner", seatAssignedAt: new Date() },
        },
      },
    });
    await prisma.seoConnection.create({
      data: {
        id: connectionId,
        userId,
        workspaceId,
        provider: "search_console",
        status: "ACTIVE",
        composioAccountId,
        entityId,
        connectedAt: NOW,
      },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        workspaceId,
        name: "Shop",
        websiteUrl: "https://shop.example/",
      },
    });
  });
  beforeEach(() => {
    env.SEO_DERIVED_DISPATCH_ENABLED = true;
  });
  afterEach(async () => {
    // Cascades to the derivations.
    await prisma.projectSeoObservation.deleteMany({
      where: { id: { in: created.splice(0) } },
    });
  });
  afterAll(async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = previous;
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("denies new claims and pending results after the source owner disconnects", async () => {
    const row = await sync();
    const claim = (await claimSeoDerived(FEEDS, NOW))!;
    const { id } = await derivationOf(row.id);
    await sync();
    await prisma.seoConnection.update({
      where: { id: connectionId },
      data: { status: "DISCONNECTED" },
    });
    try {
      expect(await claimSeoDerived(FEEDS, NOW)).toBeNull();
      await expect(
        recordSeoDerivedResult(claim.claimId, resultFor(id), NOW),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await prisma.seoConnection.update({
        where: { id: connectionId },
        data: { status: "ACTIVE" },
      });
    }
  });

  it("queues nothing and claims nothing while dispatch is off", async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = false;
    const row = await sync();

    expect(
      await prisma.projectSeoDerivation.count({
        where: { observationId: row.id },
      }),
    ).toBe(0);
    expect(await claimSeoDerived(FEEDS, NOW)).toBeNull();
  });

  it("serves seo-bot's fixture input, and claims nothing for an unknown feed", async () => {
    const row = await sync();
    const { id } = await derivationOf(row.id);

    expect(await claimSeoDerived(["page_speed"], NOW)).toBeNull();
    expect(await claimSeoDerived(FEEDS, NOW)).toEqual({
      claimId: expect.any(String),
      claimedUntil: new Date(
        NOW.getTime() + SEO_DERIVED_CLAIM_MS,
      ).toISOString(),
      input: { ...fixture.input, derivationId: id },
    });
  });

  it("gives an ended claim to the next claim and fails the derivation after 3", async () => {
    const row = await sync();
    const first = await claimSeoDerived(FEEDS, NOW);
    expect(first).not.toBeNull();
    // Leased: no second claim before it ends.
    expect(await claimSeoDerived(FEEDS, NOW)).toBeNull();
    const second = await claimSeoDerived(FEEDS, later(1));
    expect(second?.claimId).not.toBe(first?.claimId);
    const { id } = await derivationOf(row.id);
    // A later claim took it: the first claim is unknown now.
    await expect(
      recordSeoDerivedResult(first!.claimId, resultFor(id), later(1)),
    ).rejects.toMatchObject({ status: 404 });
    expect(await claimSeoDerived(FEEDS, later(2))).not.toBeNull();
    expect(await claimSeoDerived(FEEDS, later(3))).toBeNull();
    expect(await derivationOf(row.id)).toMatchObject({
      state: "failed",
      reason: "worker_failed",
      attempts: 3,
    });
  });

  it("answers 404 when a later claim takes the derivation during the post", async () => {
    const row = await sync();
    const claim = await claimSeoDerived(FEEDS, NOW);
    const { id } = await derivationOf(row.id);
    const transaction = prisma.$transaction.bind(prisma);
    // The later claim lands between the post's read and its write.
    const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      await prisma.projectSeoDerivation.update({
        where: { id },
        data: { claimId: randomUUID() },
      });
      return (transaction as (...args: unknown[]) => unknown)(...args);
    }) as never);
    try {
      await expect(
        recordSeoDerivedResult(claim!.claimId, resultFor(id), NOW),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      spy.mockRestore();
    }
  });

  it("answers the same result again with the same receipt, and another result with 409", async () => {
    const row = await sync();
    const claim = await claimSeoDerived(FEEDS, NOW);
    const { id } = await derivationOf(row.id);
    const receipt = {
      derivationId: id,
      feed: "search_console",
      state: "derived",
    };

    expect(
      await recordSeoDerivedResult(claim!.claimId, resultFor(id), NOW),
    ).toEqual(receipt);
    expect(
      await recordSeoDerivedResult(claim!.claimId, resultFor(id), NOW),
    ).toEqual(receipt);
    await expect(
      recordSeoDerivedResult(
        claim!.claimId,
        { ...resultFor(id), opportunities: [] },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await derivationOf(row.id)).toMatchObject({
      state: "derived",
      rulesVersion: fixture.result.rulesVersion,
      claimedUntil: null,
    });
  });

  it("refuses a result for another input with 422, and a claim whose input changed with 409", async () => {
    const data = payload();
    const row = await sync(data);
    const claim = await claimSeoDerived(FEEDS, NOW);
    const { id } = await derivationOf(row.id);

    await expect(
      recordSeoDerivedResult(
        claim!.claimId,
        { ...resultFor(id), observedAt: "2026-11-29T08:00:00.000Z" },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      recordSeoDerivedResult(
        claim!.claimId,
        { ...resultFor(id), derivationId: randomUUID() },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 422 });
    // An audit sync is updated in place: its derivation is queued again.
    await queueSearchConsoleDerivation(prisma, row.id, {
      ...data,
      observedAt: "2026-11-30T10:00:00.000Z",
    });
    await expect(
      recordSeoDerivedResult(claim!.claimId, resultFor(id), NOW),
    ).rejects.toMatchObject({ status: 409 });
    expect(await derivationOf(row.id)).toMatchObject({
      state: "pending",
      attempts: 0,
    });
  });

  it("shows the earlier result of the same view while the newest sync waits", async () => {
    const earlier = await sync(payload(), new Date("2026-11-23T08:00:00Z"));
    await derive(earlier.id);
    const newest = await sync(
      payload({ observedAt: "2026-12-01T08:00:00.000Z" }),
      new Date("2026-12-01T08:00:00Z"),
    );
    const other = await sync(
      payload({ pageUrls: ["https://shop.example/products/teapot"] }),
      new Date("2026-12-02T08:00:00Z"),
    );
    const legacy = await prisma.projectSeoObservation.create({
      data: {
        projectId,
        kind: "metrics",
        source: "search_console",
        sourceKey: `test:${randomUUID()}`,
        artifactHash: randomUUID(),
        payload: payload(),
        observedAt: new Date("2026-11-01T08:00:00Z"),
      },
    });
    created.push(legacy.id);

    const derivations = await loadSearchDerivations([
      other,
      newest,
      earlier,
      legacy,
    ]);
    expect(derivations.get(newest.id)).toEqual({
      observationId: earlier.id,
      result: expect.objectContaining({ derivationId: expect.any(String) }),
    });
    expect(derivations.get(newest.id)?.result?.opportunities).toHaveLength(2);
    // Another page set is another view: nothing to show yet.
    expect(derivations.get(other.id)).toEqual({
      observationId: other.id,
      result: null,
    });
    // No derivation row: the read computes it the old way.
    expect(derivations.has(legacy.id)).toBe(false);
  });

  it("finds the opportunity a Task names by a folded variant's id", async () => {
    const row = await sync();
    await derive(row.id);
    const [kettle] = fixture.result.opportunities;

    expect(
      await findDerivedOpportunity(prisma, row.id, kettle.aliasIds[0]),
    ).toMatchObject({ id: kettle.id, pageUrl: kettle.pageUrl });
    expect(
      await findDerivedOpportunity(
        prisma,
        row.id,
        "gsc:query:0000000000000000",
      ),
    ).toBeUndefined();
    expect(
      await findDerivedOpportunity(prisma, randomUUID(), kettle.id),
    ).toBeNull();
  });

  it("serves the audit fixture input only to a worker that names its feed", async () => {
    const row = await auditSync();
    const { id } = await derivationOf(row.id);

    expect(await claimSeoDerived(["page_speed"], NOW)).toBeNull();
    expect(await claimSeoDerived(FEEDS, NOW)).toBeNull();
    expect(
      await claimSeoDerived(
        ["page_speed", "search_console", "audit_discovery"],
        NOW,
      ),
    ).toEqual({
      claimId: expect.any(String),
      claimedUntil: new Date(
        NOW.getTime() + SEO_DERIVED_CLAIM_MS,
      ).toISOString(),
      input: { ...audit.input, derivationId: id },
    });
  });

  it.each(["vendor revocation", "archived audit", "closed project"])(
    "blocks queued and leased discovery after %s without changing the observation",
    async (change) => {
      const report =
        change === "archived audit"
          ? await prisma.seoAudit.create({
              data: {
                workspaceId,
                createdById: userId,
                name: "Archive after claim",
              },
            })
          : null;
      if (change === "vendor revocation")
        await prisma.vendor.create({
          data: {
            id: vendorId,
            name: "SEO worker",
            slug: vendorId,
            vendorGrants: {
              create: {
                workspaceId,
                permission: "workspace",
                status: "GRANTED",
              },
            },
          },
        });
      try {
        const row = await auditSync(undefined, report?.id);
        const claim = (await claimSeoDerived(["audit_discovery"], NOW))!;
        const { id } = await derivationOf(row.id);
        const queued = await auditSync(undefined, report?.id);
        if (report)
          await prisma.seoAudit.update({
            where: { id: report.id },
            data: { archivedAt: NOW },
          });
        else if (change === "closed project")
          await prisma.project.update({
            where: { id: projectId },
            data: { closedAt: NOW },
          });
        else
          await prisma.vendorGrant.update({
            where: { vendorId_workspaceId: { vendorId, workspaceId } },
            data: { status: "REVOKED" },
          });
        expect(await claimSeoDerived(["audit_discovery"], NOW)).toBeNull();
        expect(await derivationOf(queued.id)).toMatchObject({
          state: "failed",
          reason: "access_revoked",
        });
        await expect(
          recordSeoDerivedResult(
            claim.claimId,
            seoDerivedResultSchema.parse({ ...audit.result, derivationId: id }),
            NOW,
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(await derivationOf(row.id)).toMatchObject({
          state: "pending",
          result: null,
        });
        expect(
          await prisma.projectSeoObservation.findUniqueOrThrow({
            where: { id: row.id },
            select: { payload: true, artifactHash: true },
          }),
        ).toEqual({ payload: row.payload, artifactHash: row.artifactHash });
      } finally {
        if (change === "closed project")
          await prisma.project.update({
            where: { id: projectId },
            data: { closedAt: null },
          });
        if (change === "vendor revocation")
          await prisma.vendor.delete({ where: { id: vendorId } });
      }
    },
  );

  it("stores seo-bot's discovery in the audit's sync", async () => {
    const row = await auditSync();
    const { id, receipt, payload, artifactHash } = await discover(row.id);

    expect(receipt).toEqual({
      derivationId: id,
      feed: "audit_discovery",
      state: "derived",
    });
    expect(payload.auditPageDiscovery).toEqual(discovery);
    expect(artifactHash).not.toBe(row.artifactHash);
  });

  it("keeps a complete stored discovery over an incomplete result", async () => {
    const complete = { ...discovery, pages: discovery.pages.slice(0, 1) };
    const row = await auditSync(complete);
    const { receipt, payload, artifactHash } = await discover(row.id, {
      ...discovery,
      comparisonIncomplete: true,
    });

    expect(receipt.state).toBe("derived");
    expect(payload.auditPageDiscovery).toEqual(complete);
    expect(artifactHash).toBe(row.artifactHash);
  });

  it("refuses a discovery for other windows with 422", async () => {
    const row = await auditSync();
    const claim = await claimSeoDerived(["audit_discovery"], NOW);
    const { id } = await derivationOf(row.id);
    const result = seoDerivedResultSchema.parse({
      ...audit.result,
      derivationId: id,
      discovery: {
        ...discovery,
        recent: { from: "2026-11-01", to: "2026-11-28" },
      },
    });

    await expect(
      recordSeoDerivedResult(claim!.claimId, result, NOW),
    ).rejects.toMatchObject({ status: 422 });
    expect(await derivationOf(row.id)).toMatchObject({ state: "pending" });
  });
});
