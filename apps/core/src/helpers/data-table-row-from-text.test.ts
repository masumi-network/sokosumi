import { describe, expect, it, vi } from "vitest";

const { askSmallModel } = vi.hoisted(() => ({ askSmallModel: vi.fn() }));
vi.mock("@/lib/soko-bot/small-model", () => ({ askSmallModel }));
const { requireDataTable } = vi.hoisted(() => ({ requireDataTable: vi.fn() }));
vi.mock("@/helpers/data-table", () => ({ requireDataTable }));

import {
  draftTableRowFromText,
  tableRowFromAnswer,
} from "./data-table-row-from-text";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const column = (
  n: number,
  type: Parameters<typeof tableRowFromAnswer>[0][number]["type"],
  options: string[] = [],
  name = `Column ${n}`,
) => ({ id: id(n), name, description: "", type, options });

describe("tableRowFromAnswer", () => {
  it("keeps values that fit their column and drops the rest", () => {
    const columns = [
      column(1, "text"),
      column(2, "number"),
      column(3, "date"),
      column(4, "email"),
      column(5, "single_select", ["Lead", "Customer"]),
      column(6, "multiple_select", ["A", "B"]),
      column(7, "checkbox"),
      column(8, "url"),
    ];
    expect(
      tableRowFromAnswer(columns, {
        c0: " Ada Lovelace ",
        c1: "1,250.50",
        c2: "2026-02-30",
        c3: "ada@example.com",
        c4: "Prospect",
        c5: "A; B; A",
        c6: "yes",
        c7: "javascript:alert(1)",
      }),
    ).toEqual({
      [id(1)]: "Ada Lovelace",
      [id(2)]: 1250.5,
      [id(4)]: "ada@example.com",
      [id(6)]: ["A", "B"],
      [id(7)]: true,
    });
  });

  it("skips empty answers, unknown keys and filled-automatically columns", () => {
    expect(
      tableRowFromAnswer([column(1, "text"), column(2, "last_updated")], {
        c0: "  ",
        c1: "2026-01-01",
        c9: "extra",
      }),
    ).toEqual({});
  });

  it("reads a valid date and a false checkbox", () => {
    expect(
      tableRowFromAnswer([column(1, "date"), column(2, "checkbox")], {
        c0: "2026-03-04",
        c1: "No",
      }),
    ).toEqual({ [id(1)]: "2026-03-04", [id(2)]: false });
  });
});

describe("draftTableRowFromText", () => {
  it("asks the small model about the table's columns and returns checked values", async () => {
    requireDataTable.mockResolvedValue({
      id: id(9),
      columns: [
        {
          ...column(1, "text", [], "Name"),
          tableId: id(9),
          position: 0,
          version: 1,
          width: null,
          wrap: null,
        },
        {
          ...column(2, "number", [], "Seats"),
          tableId: id(9),
          position: 1,
          version: 1,
          width: null,
          wrap: null,
        },
      ],
    });
    askSmallModel.mockResolvedValue({
      output: { c0: "Ada", c1: "twelve" },
      costUsd: 0,
    });
    const actor = {
      workspaceId: "w",
      userId: "u",
      actorId: "u",
      actorKind: "user" as const,
    };
    await expect(
      draftTableRowFromText(actor, id(9), "Ada wants seats"),
    ).resolves.toEqual({ [id(1)]: "Ada" });
    expect(requireDataTable).toHaveBeenCalledWith(actor, id(9));
    const call = askSmallModel.mock.calls[0][0];
    expect(call.prompt).toContain("c0: Name (text)");
    expect(call.prompt).toContain("<text>\nAda wants seats\n</text>");
    expect(call.schema.safeParse({ c0: "x", c1: null }).success).toBe(true);
  });

  it("refuses a table with no column it can fill", async () => {
    requireDataTable.mockResolvedValue({
      id: id(9),
      columns: [
        {
          ...column(1, "last_updated"),
          tableId: id(9),
          position: 0,
          version: 1,
          width: null,
          wrap: null,
        },
      ],
    });
    await expect(
      draftTableRowFromText(
        { workspaceId: "w", userId: "u", actorId: "u", actorKind: "user" },
        id(9),
        "text",
      ),
    ).rejects.toThrow("This table has no columns to fill");
  });
});
