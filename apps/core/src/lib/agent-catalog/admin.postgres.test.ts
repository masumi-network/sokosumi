/**
 * The admin Agent list sorted by display name (override, else registry name)
 * against a real database: that order, its search and its cursor are SQL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import { listAgents } from "./admin";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const marker = randomUUID();
const agents = [
  // id suffix, registry name, override name, status
  ["a", "bravo", null, "ONLINE"],
  ["b", "zulu", "alpha", "ONLINE"],
  ["c", "charlie 100%_\\", null, "OFFLINE"],
  ["d", "bravo", null, "ONLINE"],
] as const;
const id = (suffix: string) => `${marker}-${suffix}`;

describe.runIf(enabled)("admin Agents by display name on PostgreSQL", () => {
  const scope = () => createNetworkScope("mainnet");

  beforeAll(async () => {
    for (const [suffix, name, override, status] of agents) {
      await scope().networkDb.agent.create({
        data: {
          id: id(suffix),
          blockchainIdentifier: `chain-${id(suffix)}`,
          name,
          status,
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          isShown: true,
          pricing: {
            create: { id: `price-${id(suffix)}`, pricingType: "FREE" },
          },
          ...(override
            ? { metadataOverride: { create: { name: override } } }
            : {}),
        },
      });
    }
  });

  afterAll(async () => {
    const db = scope().networkDb;
    const ids = agents.map(([suffix]) => id(suffix));
    await db.agent.deleteMany({ where: { id: { in: ids } } });
    await db.agentPricing.deleteMany({
      where: { id: { in: ids.map((agentId) => `price-${agentId}`) } },
    });
  });

  async function list(options: Partial<Parameters<typeof listAgents>[1]>) {
    const result = await listAgents(scope(), {
      sortBy: "displayName",
      sortOrder: "asc",
      take: 10,
      q: marker,
      ...options,
    });
    return {
      ids: result.agents.map((agent) => agent.id.slice(marker.length + 1)),
      hasMore: result.hasMore,
    };
  }

  it("orders by override name, else registry name, then id", async () => {
    expect((await list({})).ids).toEqual(["b", "a", "d", "c"]);
    expect((await list({ sortOrder: "desc" })).ids).toEqual([
      "c",
      "d",
      "a",
      "b",
    ]);
  });

  it("pages after a cursor, and an unknown cursor pages nothing", async () => {
    expect(await list({ take: 2 })).toEqual({
      ids: ["b", "a"],
      hasMore: true,
    });
    expect(await list({ take: 2, cursor: id("a") })).toEqual({
      ids: ["d", "c"],
      hasMore: false,
    });
    expect(
      (await list({ sortOrder: "desc", cursor: id("d"), take: 1 })).ids,
    ).toEqual(["a"]);
    expect((await list({ cursor: id("missing") })).ids).toEqual([]);
  });

  it("filters by status, with and without a cursor", async () => {
    expect((await list({ status: "OFFLINE" })).ids).toEqual(["c"]);
    expect((await list({ status: "ONLINE", cursor: id("a") })).ids).toEqual([
      "d",
    ]);
  });

  it("searches both names and the identifier, taking % _ \\ literally", async () => {
    expect((await list({ q: "ALPHA" })).ids).toContain("b");
    expect((await list({ q: "zulu" })).ids).toContain("b");
    expect((await list({ q: `chain-${id("d")}` })).ids).toEqual(["d"]);
    expect((await list({ q: "100%_\\" })).ids).toContain("c");
    expect((await list({ q: `${marker}%a` })).ids).toEqual([]);
    expect((await list({ q: `${marker}_a` })).ids).toEqual([]);
    // No search term binds NULL and lists every Agent.
    expect((await list({ q: undefined, take: 100 })).ids).toHaveLength(4);
  });
});
