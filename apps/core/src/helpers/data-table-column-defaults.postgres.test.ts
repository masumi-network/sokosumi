/**
 * A column default fills a new row that leaves the column out, for every
 * writer (New row, CSV append, a Soko Bot). An explicit blank stays blank, and
 * a default must be a value the column would accept in a cell.
 */
import { randomUUID } from "node:crypto";
import { tableMutationWithDefaultsSchema } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import {
  batchTableRows,
  createDataTable,
  mutateDataTable,
  readTableOperation,
  type TableActor,
} from "./data-table";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const workspaceId = randomUUID();
const actor: TableActor = {
  workspaceId,
  userId,
  actorId: userId,
  actorKind: "user",
};

describe.runIf(enabled)("table column defaults on PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Defaults test",
        email: `defaults-${userId}@sokosumi.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.workspace.create({ data: { id: workspaceId, userId } });
  });
  afterAll(async () => {
    await prisma.dataTable.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("fills left-out columns on insert, keeps explicit blanks, and can be changed or cleared", async () => {
    const nameId = randomUUID();
    const statusId = randomUUID();
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Leads",
      description: "",
      columns: [
        {
          id: nameId,
          name: "Name",
          type: "text",
          description: "",
          options: [],
        },
        {
          id: statusId,
          name: "Status",
          type: "single_select",
          description: "",
          options: ["New", "Won"],
          defaultValue: "New",
        },
      ],
      rows: [{ values: { [nameId]: "Ada" }, evidence: {} }],
    });
    expect(table.columns[1]).toMatchObject({ defaultValue: "New" });
    expect(table.columns[0]).toMatchObject({ defaultValue: null });
    const created = await prisma.tableRow.findFirstOrThrow({
      where: { tableId: table.id },
    });
    expect(created.values).toEqual({ [nameId]: "Ada", [statusId]: "New" });

    const batch = await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [
        { values: {}, evidence: {} },
        { values: { [statusId]: null }, evidence: {} },
        { values: { [statusId]: "Won" }, evidence: {} },
      ],
      patch: [],
    });
    expect(batch.rows.map((row) => row.values[statusId])).toEqual([
      "New",
      null,
      "Won",
    ]);

    // A writer that lists columns without a default keeps the stored one.
    const renamed = await mutateDataTable(
      actor,
      table.id,
      tableMutationWithDefaultsSchema.parse({
        key: randomUUID(),
        version: table.version,
        columns: [
          { id: nameId, name: "Name", type: "text" },
          {
            id: statusId,
            name: "Stage",
            type: "single_select",
            options: ["New", "Won"],
          },
        ],
      }),
    );
    expect(renamed.columns[1]).toMatchObject({
      name: "Stage",
      defaultValue: "New",
    });

    const cleared = await mutateDataTable(
      actor,
      table.id,
      tableMutationWithDefaultsSchema.parse({
        key: randomUUID(),
        version: renamed.version,
        columns: [
          renamed.columns[0],
          { ...renamed.columns[1], defaultValue: null },
        ],
      }),
    );
    expect(cleared.columns[1]).toMatchObject({ defaultValue: null });
    const after = await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [{ values: {}, evidence: {} }],
      patch: [],
    });
    expect(after.rows[0]?.values).toEqual({});
  });

  it("rejects a default the column would not accept", async () => {
    const column = {
      id: randomUUID(),
      name: "Status",
      type: "single_select" as const,
      description: "",
      options: ["New"],
    };
    await expect(
      createDataTable(actor, {
        key: randomUUID(),
        title: "Bad default",
        description: "",
        columns: [{ ...column, defaultValue: "Lost" }],
        rows: [],
      }),
    ).rejects.toThrow();
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Good default",
      description: "",
      columns: [{ ...column, defaultValue: "New" }],
      rows: [],
    });
    // Removing the option the stored default uses is refused too.
    await expect(
      mutateDataTable(
        actor,
        table.id,
        tableMutationWithDefaultsSchema.parse({
          key: randomUUID(),
          version: table.version,
          columns: [
            {
              id: column.id,
              name: "Status",
              type: "single_select",
              options: ["Won"],
            },
          ],
        }),
      ),
    ).rejects.toThrow("default");
  });

  it("replays a receipt stored before column defaults with no default", async () => {
    const key = randomUUID();
    const body = {
      key,
      title: "Old receipt",
      description: "",
      columns: [
        {
          id: randomUUID(),
          name: "Name",
          type: "text" as const,
          description: "",
          options: [],
        },
      ],
      rows: [],
    };
    const table = await createDataTable(actor, body);
    // Strip the field as a pre-deploy receipt would have it.
    const stored = await prisma.tableOperation.findFirstOrThrow({
      where: { workspaceId, key },
    });
    const legacy = stored.result as { columns: Record<string, unknown>[] };
    await prisma.tableOperation.update({
      where: { id: stored.id },
      data: {
        result: jsonInput({
          ...legacy,
          columns: legacy.columns.map(
            ({ defaultValue: _, ...column }) => column,
          ),
        }),
      },
    });
    const replayed = await createDataTable(actor, body);
    expect(replayed.id).toBe(table.id);
    expect(replayed.columns[0]).toMatchObject({ defaultValue: null });
    const read = await readTableOperation(actor, key, { create: body });
    expect(
      (read.result as { columns: { defaultValue: unknown }[] }).columns[0],
    ).toMatchObject({ defaultValue: null });
  });

  it("never lets a Soko Bot write set or clear a column default", async () => {
    const bot: TableActor = {
      workspaceId,
      userId,
      actorId: randomUUID(),
      actorKind: "sokoBot",
      ownerChat: true,
    };
    const statusId = randomUUID();
    const status = {
      id: statusId,
      name: "Status",
      type: "single_select" as const,
      description: "",
      options: ["New", "Won"],
    };
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Bot writes",
      description: "",
      columns: [{ ...status, defaultValue: "New" }],
      rows: [],
    });
    // The bot sends the field anyway: it is dropped, so the default stays.
    const renamed = await mutateDataTable(bot, table.id, {
      key: randomUUID(),
      version: table.version,
      columns: [{ ...status, name: "Stage", defaultValue: null }],
    });
    expect(renamed.columns[0]).toMatchObject({
      name: "Stage",
      defaultValue: "New",
    });
    const created = await createDataTable(bot, {
      key: randomUUID(),
      title: "Bot table",
      description: "",
      columns: [{ ...status, id: randomUUID(), defaultValue: "Won" }],
      rows: [],
    });
    expect(created.columns[0]).toMatchObject({ defaultValue: null });
  });

  it("counts up without repeating a number, across archived rows and two writers", async () => {
    const column = {
      id: randomUUID(),
      name: "Invoice",
      type: "text" as const,
      description: "",
      options: [],
      defaultValue: { countFrom: "INV-0001" },
    };
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Invoices",
      description: "",
      columns: [column],
      rows: [{ values: {}, evidence: {} }],
    });
    expect(table.columns[0]).toMatchObject({
      defaultValue: { countFrom: "INV-0001" },
    });
    const add = async (...values: Record<string, string | null>[]) =>
      (
        await batchTableRows(actor, table.id, {
          key: randomUUID(),
          insert: values.map((value) => ({ values: value, evidence: {} })),
          patch: [],
        })
      ).rows;
    const [second] = await add({});
    expect(second.values[column.id]).toBe("INV-0002");
    await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [],
      patch: [
        {
          id: second.id,
          version: second.version,
          values: {},
          evidence: {},
          archived: true,
        },
      ],
    });
    await add({ [column.id]: "Draft 900" }, { [column.id]: null });
    const both = await Promise.all([add({}), add({})]);
    expect(both.map(([row]) => row.values[column.id]).sort()).toEqual([
      "INV-0003",
      "INV-0004",
    ]);
  });

  it("keeps several counting columns apart, each after its own highest", async () => {
    const [invoice, order, unused] = [randomUUID(), randomUUID(), randomUUID()];
    const column = { description: "", options: [] };
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Several counts",
      description: "",
      columns: [
        {
          ...column,
          id: invoice,
          name: "Invoice",
          type: "text",
          defaultValue: { countFrom: "INV-01" },
        },
        {
          ...column,
          id: order,
          name: "Order",
          type: "number",
          defaultValue: { countFrom: "5" },
        },
        {
          ...column,
          id: unused,
          name: "Quote's",
          type: "text",
          defaultValue: { countFrom: "Q'%-7" },
        },
      ],
      rows: [
        {
          values: { [invoice]: "INV-41", [order]: 90, [unused]: null },
          evidence: {},
        },
        {
          values: { [invoice]: "OLD-99", [order]: 1.5, [unused]: null },
          evidence: {},
        },
      ],
    });
    const { rows } = await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [{ values: {}, evidence: {} }],
      patch: [],
    });
    expect(rows[0].values).toEqual({
      [invoice]: "INV-42",
      [order]: 91,
      [unused]: "Q'%-7",
    });
  });

  it("answers 422 when a count has no 15-digit number left", async () => {
    const id = randomUUID();
    const table = await createDataTable(actor, {
      key: randomUUID(),
      title: "Full count",
      description: "",
      columns: [
        {
          id,
          name: "Invoice",
          type: "text",
          description: "",
          options: [],
          defaultValue: { countFrom: "INV-1" },
        },
      ],
      rows: [{ values: { [id]: "INV-999999999999999" }, evidence: {} }],
    });
    await expect(
      batchTableRows(actor, table.id, {
        key: randomUUID(),
        insert: [{ values: {}, evidence: {} }],
        patch: [],
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(await prisma.tableRow.count({ where: { tableId: table.id } })).toBe(
      1,
    );
  });

  it("counts whole numbers in a number column and refuses a count that does not fit", async () => {
    const column = {
      id: randomUUID(),
      name: "Order",
      type: "number" as const,
      description: "",
      options: [],
    };
    const create = (countFrom: string) =>
      createDataTable(actor, {
        key: randomUUID(),
        title: "Orders",
        description: "",
        columns: [{ ...column, id: randomUUID(), defaultValue: { countFrom } }],
        rows: [],
      });
    await expect(create("A-1")).rejects.toThrow("does not fit this column");
    const table = await create("100");
    const id = table.columns[0].id;
    const { rows } = await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [{}, { [id]: 250.5 }, { [id]: 180 }, {}].map((values) => ({
        values,
        evidence: {},
      })),
      patch: [],
    });
    expect(rows.map((row) => row.values[id])).toEqual([181, 250.5, 180, 182]);
    const next = await batchTableRows(actor, table.id, {
      key: randomUUID(),
      insert: [{ values: {}, evidence: {} }],
      patch: [],
    });
    expect(next.rows[0].values[id]).toBe(183);
  });
});
