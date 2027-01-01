/** A real store and real encryption. Only the analytics provider and Composio are local fakes. */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { prepareTasksForUserDeletion } from "@/helpers/user-deletion-tasks";
import prisma from "@/lib/db/prisma";
import { expectCoreLog } from "@/test/core-log";
import { disconnectSeoConnection } from "./seo-connection-oauth.service";
import {
  getSeoKeyConnection,
  keyConnectionVersion,
  openSeoConnectionKey,
  resolveSeoKeyConnection,
  saveSeoConnectionKey,
} from "./seo-key-connections.service";

const network = vi.hoisted(() => ({ fetch: vi.fn(), revoke: vi.fn() }));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: network.fetch,
}));
vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  deleteProjectSocialConnectionIntent: network.revoke,
}));

const database = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(
    database?.startsWith("postgres") &&
      ["127.0.0.1", "localhost"].includes(new URL(database).hostname),
  );
const owner = { userId: randomUUID(), workspaceId: randomUUID() };
const other = { userId: randomUUID(), workspaceId: randomUUID() };
const KEY = "first-plausible-key";
const row = () =>
  prisma.seoConnection.findUnique({
    where: { workspaceId_userId_provider: { ...owner, provider: "plausible" } },
  });
const stored = async (person = owner) => {
  const connection = await resolveSeoKeyConnection(person, "plausible");
  return connection && openSeoConnectionKey(connection);
};

describe.skipIf(!enabled)("Stored analytics keys", () => {
  beforeAll(async () => {
    for (const fixture of [owner, other])
      await prisma.user.create({
        data: {
          id: fixture.userId,
          name: "Stored key fixture",
          email: `${fixture.userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: fixture.workspaceId } },
        },
      });
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await prisma.seoConnection.deleteMany({ where: { OR: [owner, other] } });
    network.fetch.mockImplementation(async () =>
      Response.json({ sites: [{ domain: "example.test" }] }),
    );
    network.revoke.mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await prisma.workspace.deleteMany({
      where: { id: { in: [owner.workspaceId, other.workspaceId] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [owner.userId, other.userId] } },
    });
  });

  it("stores the key encrypted, for its owner only, and returns a status without it", async () => {
    const status = await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    expect(status).toMatchObject({ status: "connected", source: "native" });
    expect(JSON.stringify([status, await row()])).not.toContain(KEY);
    expect(await stored()).toBe(KEY);
    expect(await stored(other)).toBeNull();
    await expect(
      resolveSeoKeyConnection({ ...owner, userId: other.userId }, "plausible"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("replaces a key under another version, and keeps the old one when the provider refuses", async () => {
    await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    const first = await resolveSeoKeyConnection(owner, "plausible");
    await saveSeoConnectionKey(owner, "plausible", { key: "second-key" });
    const second = await resolveSeoKeyConnection(owner, "plausible");
    expect(keyConnectionVersion(second!)).not.toBe(
      keyConnectionVersion(first!),
    );
    const warnings = expectCoreLog("warn", "Web analytics could not be read.");
    network.fetch.mockImplementation(async () =>
      Response.json({ error: "bad third-key" }, { status: 401 }),
    );
    await expect(
      saveSeoConnectionKey(owner, "plausible", { key: "third-key" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(JSON.stringify(warnings)).not.toContain("third-key");
    expect(await stored()).toBe("second-key");
  });

  it("keeps the Umami address sealed with its key, and takes an address for Umami only", async () => {
    network.fetch.mockImplementation(async () => Response.json({ data: [] }));
    await expect(
      saveSeoConnectionKey(owner, "umami", { key: KEY }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      saveSeoConnectionKey(owner, "plausible", {
        key: KEY,
        address: "https://stats.example.test",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(network.fetch).not.toHaveBeenCalled();
    await saveSeoConnectionKey(owner, "umami", {
      key: KEY,
      address: "https://stats.example.test/dashboard",
    });
    expect(String(network.fetch.mock.calls[0]![0])).toMatch(
      /^https:\/\/stats\.example\.test\/api\/websites\?/,
    );
    const umami = await resolveSeoKeyConnection(owner, "umami");
    expect(JSON.parse(await openSeoConnectionKey(umami!))).toEqual({
      api: "https://stats.example.test/api",
      key: KEY,
    });
  });

  it("erases the key on disconnect, also when that happens while a new key is checked", async () => {
    await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    network.fetch.mockImplementation(async () => {
      await disconnectSeoConnection(owner, "plausible");
      return Response.json({ sites: [] });
    });
    await expect(
      saveSeoConnectionKey(owner, "plausible", { key: "late-key" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await row()).toMatchObject({ keyCiphertext: null, keyId: null });
    expect(await getSeoKeyConnection(owner, "plausible")).toMatchObject({
      status: "not_connected",
    });
    expect(network.revoke).not.toHaveBeenCalled();
  });

  it("asks for a new key where Composio held one, then revokes the old account", async () => {
    await prisma.seoConnection.create({
      data: {
        ...owner,
        provider: "plausible",
        status: "ACTIVE",
        revision: 1,
        composioAccountId: "ca-old",
        entityId: "old-entity",
      },
    });
    expect(await getSeoKeyConnection(owner, "plausible")).toMatchObject({
      status: "needs_reconnect",
    });
    expect(await stored()).toBeNull();
    await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    expect(await row()).toMatchObject({
      composioAccountId: null,
      entityId: null,
    });
    expect(network.revoke).toHaveBeenCalledExactlyOnceWith({
      connectedAccountId: "ca-old",
    });
  });

  it("treats a key from another secret as refused", async () => {
    await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    await prisma.seoConnection.updateMany({
      where: owner,
      data: { keyCiphertext: "00".repeat(40) },
    });
    await expect(stored()).rejects.toMatchObject({ reason: "refused" });
  });

  it("saves no key for a person whose account deletion is running", async () => {
    const organization = await prisma.organization.create({
      data: {
        id: randomUUID(),
        name: "Key race fixture",
        slug: `key-race-${randomUUID()}`,
        createdAt: new Date(),
      },
    });
    const person = { userId: randomUUID(), workspaceId: randomUUID() };
    await prisma.workspace.create({
      data: { id: person.workspaceId, organizationId: organization.id },
    });
    await prisma.user.create({
      data: {
        id: person.userId,
        name: "Key race fixture",
        email: `${person.userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: {
          create: {
            id: randomUUID(),
            organizationId: organization.id,
            role: "member",
            createdAt: new Date(),
          },
        },
      },
    });
    const ready = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    // The same lock and order as the account deletion.
    const deletion = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${person.userId} FOR UPDATE`;
        await tx.seoConnection.deleteMany({ where: { userId: person.userId } });
        ready.resolve();
        await finish.promise;
        await tx.user.delete({ where: { id: person.userId } });
      },
      { timeout: 20_000 },
    );
    await ready.promise;
    const save = saveSeoConnectionKey(person, "plausible", { key: KEY }).then(
      () => "saved",
      ({ status }) => status,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    finish.resolve();
    await deletion;
    expect(await save).toBe(409);
    expect(
      await prisma.seoConnection.count({ where: { userId: person.userId } }),
    ).toBe(0);
    await prisma.workspace.delete({ where: { id: person.workspaceId } });
    await prisma.organization.delete({ where: { id: organization.id } });
  });

  it("deletes a person's keys with the account, and nobody else's", async () => {
    await saveSeoConnectionKey(owner, "plausible", { key: KEY });
    await saveSeoConnectionKey(other, "plausible", { key: "other-key" });
    await prepareTasksForUserDeletion(owner.userId, prisma);
    expect(await row()).toBeNull();
    expect(await stored(other)).toBe("other-key");
  });
});
