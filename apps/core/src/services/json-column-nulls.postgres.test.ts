/**
 * How empty JSON values are stored, read and filtered today (Prisma 7). A
 * Prisma major that changes any of it must fail here.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/json-column-nulls.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDataTable, mutateDataTable } from "@/helpers/data-table";
import { jsonInput, nullableJsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { buildRuntimeCoworkerVisibilityWhere } from "@/routes/v1/coworkers/self-service";
import {
  createContactList,
  updateContactList,
} from "@/services/contact-lists.service";
import { updateDataRoomSettings } from "@/services/data-room-members.service";
import { queueSeoDerivation } from "@/services/seo-derived-claims";
import { sokoBotRuntimeService } from "@/services/soko-bot-runtime.service";
import { recordSandboxAction } from "@/services/soko-bot-sandbox-turn.service";
import { storedColumn } from "@/test/stored-column";

// Who may call is not under test; what the call stores is.
vi.mock("@/services/soko-bot-runtime.service", () => ({
  sokoBotRuntimeService: { authorize: vi.fn() },
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const workspaceId = randomUUID();
const vendorId = randomUUID();
const projectId = randomUUID();
const actor = { workspaceId, userId, sokoBotId: null };

describe.runIf(enabled)("empty JSON values on PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "JSON nulls",
        email: `json-nulls-${userId}@sokosumi.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.workspace.create({ data: { id: workspaceId, userId } });
    await prisma.project.create({
      data: { id: projectId, workspaceId, name: "JSON nulls" },
    });
    await prisma.vendor.create({
      data: { id: vendorId, name: "JSON nulls", slug: `json-${vendorId}` },
    });
  });

  afterAll(async () => {
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.sokoBot.deleteMany({ where: { workspaceId } });
    await prisma.contact.deleteMany({ where: { workspaceId } });
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.dataTable.deleteMany({ where: { workspaceId } });
    await prisma.contactList.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  async function list(
    smartFilter?: Prisma.ContactListCreateInput["smartFilter"],
  ) {
    const name = randomUUID();
    const row = await prisma.contactList.create({
      data: {
        workspaceId,
        name,
        nameKey: name,
        color: "blue",
        createdByUserId: userId,
        ...(smartFilter !== undefined && { smartFilter }),
      },
    });
    return row.id;
  }
  const storedFilter = (id: string) =>
    storedColumn(sharedTable("contact_list"), "smartFilter", id);

  it("writes SQL NULL for DbNull and an omitted value, JSON null for JsonNull", async () => {
    expect(await storedFilter(await list(Prisma.DbNull))).toBe("SQL NULL");
    expect(await storedFilter(await list())).toBe("SQL NULL");
    expect(await storedFilter(await list(Prisma.JsonNull))).toBe("null");
    expect(await storedFilter(await list(nullableJsonInput(null)))).toBe(
      "SQL NULL",
    );
    expect(await storedFilter(await list({ a: null, b: [null] }))).toBe(
      '{"a": null, "b": [null]}',
    );
  });

  // The types forbid it, so only a cast or `any` gets one here.
  // A major that writes SQL NULL would also fail the required columns.
  it("stores a plain null as JSON null, in an optional and a required column", async () => {
    expect(await storedFilter(await list(null as never))).toBe("null");

    const updated = await list({ a: 1 });
    await prisma.contactList.update({
      where: { id: updated },
      data: { smartFilter: null as never },
    });
    expect(await storedFilter(updated)).toBe("null");

    const many = await list({ a: 1 });
    await prisma.contactList.updateMany({
      where: { id: many },
      data: { smartFilter: null as never },
    });
    expect(await storedFilter(many)).toBe("null");

    const id = randomUUID();
    await prisma.contact.createMany({
      data: [
        {
          id,
          workspaceId,
          name: "Required",
          createdByUserId: userId,
          customFields: null as never,
        },
      ],
    });
    expect(await storedColumn(sharedTable("contact"), "customFields", id)).toBe(
      "null",
    );

    await expect(
      prisma.contactList.findMany({
        where: { workspaceId, smartFilter: null as never },
      }),
    ).rejects.toThrow("must not be null");
  });

  it("stores a null given to jsonInput as JSON null", async () => {
    expect(jsonInput(null)).toBe(Prisma.JsonNull);
    expect(await storedFilter(await list(jsonInput(null)))).toBe("null");

    const updated = await list({ a: 1 });
    await prisma.contactList.update({
      where: { id: updated },
      data: { smartFilter: jsonInput(null) },
    });
    expect(await storedFilter(updated)).toBe("null");
  });

  it("stores a sandbox tool call without input as JSON null", async () => {
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId,
        userId,
        createdByUserId: userId,
        versionId: "cmo-v22",
        name: "Bot",
      },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId,
        requestedByUserId: userId,
        network: "mainnet",
        clientTurnId: randomUUID(),
        versionId: "cmo-v22",
        userMessage: "Hi",
        capabilityNames: [],
        source: "CHAT",
        deadlineAt: new Date(Date.now() + 60_000),
      },
    });
    vi.mocked(sokoBotRuntimeService.authorize).mockResolvedValue({
      grant: { capabilities: ["workspace_write"] },
      scope: { network: "mainnet" },
    } as never);

    await recordSandboxAction(
      { sessionId: "session", turnId: turn.id } as never,
      { name: "workspace_write", toolCallId: "call", toolInput: undefined },
    );

    const call = await prisma.sokoBotToolCall.findFirstOrThrow({
      where: { turnId: turn.id },
    });
    expect(
      await storedColumn(sharedTable("soko_bot_tool_call"), "input", call.id),
    ).toBe("null");
    // Never written here: SQL NULL, and it reads the same.
    expect(
      await storedColumn(sharedTable("soko_bot_tool_call"), "result", call.id),
    ).toBe("SQL NULL");
    expect([call.input, call.result]).toEqual([null, null]);
  });

  it("reads both kinds of null back as null", async () => {
    for (const written of [Prisma.DbNull, Prisma.JsonNull]) {
      const id = await list(written);
      const row = await prisma.contactList.findUniqueOrThrow({ where: { id } });
      expect(row.smartFilter).toBeNull();
      const raw = await prisma.$queryRaw<{ smartFilter: unknown }[]>`
        SELECT "smartFilter" FROM ${sharedTable("contact_list")} WHERE id = ${id}::uuid`;
      expect(raw).toEqual([{ smartFilter: null }]);
    }
  });

  it("filters SQL NULL, JSON null and a path to nothing apart", async () => {
    const rows = {
      sql: await list(Prisma.DbNull),
      json: await list(Prisma.JsonNull),
      missing: await list({}),
      nullKey: await list({ key: null }),
      value: await list({ key: "x" }),
    };
    const matching = async (filter: Prisma.JsonNullableFilter) => {
      const found = await prisma.contactList.findMany({
        where: { id: { in: Object.values(rows) }, smartFilter: filter },
        select: { id: true },
      });
      const ids = new Set(found.map((row) => row.id));
      return Object.entries(rows)
        .filter(([, id]) => ids.has(id))
        .map(([name]) => name);
    };

    expect(await matching({ equals: Prisma.DbNull })).toEqual(["sql"]);
    expect(await matching({ equals: Prisma.JsonNull })).toEqual(["json"]);
    // What `jsonInput` returned for null before it returned `Prisma.JsonNull`.
    expect(await matching({ equals: null as never })).toEqual(["json"]);
    expect(await matching({ equals: jsonInput(null) })).toEqual(["json"]);
    expect(await matching({ equals: Prisma.AnyNull })).toEqual(["sql", "json"]);
    // A compare-and-set of a value read back as null, written `?? DbNull`,
    // does not match a stored JSON null.
    const read = await prisma.contactList.findUniqueOrThrow({
      where: { id: rows.json },
    });
    expect(
      await matching({ equals: read.smartFilter ?? Prisma.DbNull }),
    ).toEqual(["sql"]);

    const path = ["key"];
    expect({
      dbNull: await matching({ path, equals: Prisma.DbNull }),
      jsonNull: await matching({ path, equals: Prisma.JsonNull }),
      anyNull: await matching({ path, equals: Prisma.AnyNull }),
      notDbNull: await matching({ path, not: Prisma.DbNull }),
      notAnyNull: await matching({ path, not: Prisma.AnyNull }),
    }).toMatchInlineSnapshot(`
      {
        "anyNull": [
          "sql",
          "json",
          "missing",
          "nullKey",
        ],
        "dbNull": [
          "sql",
          "json",
          "missing",
        ],
        "jsonNull": [
          "nullKey",
        ],
        "notAnyNull": [
          "value",
        ],
        "notDbNull": [
          "nullKey",
          "value",
        ],
      }
    `);
  });

  it("keeps a retired Coworker private and every other empty metadata visible", async () => {
    const coworker = async (
      name: string,
      metadata?: Prisma.CoworkerCreateInput["metadata"],
    ) => {
      await prisma.coworker.create({
        data: { slug: randomUUID(), name, vendorId, metadata },
      });
    };
    await coworker("sql null", Prisma.DbNull);
    await coworker("json null", Prisma.JsonNull);
    await coworker("no key", { channels: {} });
    await coworker("null key", { retiredWithRuntimeOwner: null });
    await coworker("retired", { retiredWithRuntimeOwner: true });
    const visible = buildRuntimeCoworkerVisibilityWhere({
      actor: "user",
      userId,
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });

    const found = await prisma.coworker.findMany({
      where: { AND: [visible ?? {}, { vendorId }] },
      select: { name: true },
    });

    expect(found.map((row) => row.name).sort()).toMatchInlineSnapshot(`
      [
        "json null",
        "no key",
        "null key",
        "sql null",
      ]
    `);
  });

  it("stores a cleared or absent smart filter as SQL NULL, and refers only to such a list", async () => {
    const input = { color: "blue" as const };
    const manual = await prisma.$transaction((tx) =>
      createContactList(tx, actor, { ...input, name: "Manual" }),
    );
    expect(await storedFilter(manual.id)).toBe("SQL NULL");
    const smart = await prisma.$transaction((tx) =>
      createContactList(tx, actor, {
        ...input,
        name: "Smart",
        smartFilter: { listIds: [manual.id] },
      }),
    );
    await prisma.$transaction((tx) =>
      updateContactList(tx, actor, smart.id, { smartFilter: null }),
    );
    expect(await storedFilter(smart.id)).toBe("SQL NULL");

    // A list whose filter is a JSON null is not a manual list.
    const jsonNullList = await list(Prisma.JsonNull);
    await expect(
      prisma.$transaction((tx) =>
        createContactList(tx, actor, {
          ...input,
          name: "Refers",
          smartFilter: { listIds: [jsonNullList] },
        }),
      ),
    ).rejects.toThrow("only refer to manual lists");
  });

  it("clears a data room's company page to SQL NULL", async () => {
    const room = await prisma.dataRoom.create({
      data: {
        workspaceId,
        sourceScope: "USER",
        ownerId: userId,
        folderPath: "Room",
        createdByUserId: userId,
        token: randomUUID(),
        company: { legalName: "Acme" },
      },
    });

    const updated = await updateDataRoomSettings({
      store: {
        scope: "user",
        ownerId: userId,
        actor: { kind: "user", userId },
      } as never,
      roomId: room.id,
      company: null,
    });

    expect(updated.company).toBeNull();
    expect(
      await storedColumn(sharedTable("data_room"), "company", room.id),
    ).toBe("SQL NULL");
  });

  it("stores a refused derivation input as SQL NULL, new and queued again", async () => {
    const observation = await prisma.projectSeoObservation.create({
      data: {
        projectId,
        kind: "audit_lite",
        source: "test",
        sourceKey: randomUUID(),
        artifactHash: "hash",
        pageIds: [],
        payload: {},
        observedAt: new Date(),
      },
    });
    const stored = async () => {
      const row = await prisma.projectSeoDerivation.findFirstOrThrow({
        where: { observationId: observation.id },
      });
      return storedColumn(
        sharedTable("project_seo_derivation"),
        "input",
        row.id,
      );
    };
    const queue = () =>
      queueSeoDerivation(prisma, observation.id, "site_evidence", () => ({}));

    await queue();
    expect(await stored()).toBe("SQL NULL");
    await prisma.projectSeoDerivation.updateMany({
      where: { observationId: observation.id },
      data: { input: { old: true } },
    });
    await queue();
    expect(await stored()).toBe("SQL NULL");
  });

  it("counts a column as empty when its cells are missing or JSON null", async () => {
    const tableActor = {
      workspaceId,
      userId,
      actorId: userId,
      actorKind: "user" as const,
    };
    const columnId = randomUUID();
    const column = {
      id: columnId,
      name: "Note",
      type: "text" as const,
      description: "",
      options: [],
    };
    const table = await createDataTable(tableActor, {
      key: randomUUID(),
      title: "Empty cells",
      description: "",
      columns: [column],
      rows: [
        { values: {}, evidence: {} },
        { values: { [columnId]: null }, evidence: {} },
      ],
    });
    const retype = (version: number, type: "number" | "text") =>
      mutateDataTable(tableActor, table.id, {
        key: randomUUID(),
        version,
        columns: [{ ...column, type }],
      });

    await retype(table.version, "number");
    const row = await prisma.tableRow.findFirstOrThrow({
      where: { tableId: table.id },
    });
    await prisma.tableRow.update({
      where: { id: row.id },
      data: { values: { [columnId]: 1 } },
    });
    const current = await prisma.dataTable.findUniqueOrThrow({
      where: { id: table.id },
    });
    await expect(retype(current.version, "text")).rejects.toThrow(
      "populated column",
    );
  });
});
