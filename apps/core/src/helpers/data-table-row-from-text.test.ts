import { beforeEach, describe, expect, it, vi } from "vitest";

const { askSmallModel } = vi.hoisted(() => ({ askSmallModel: vi.fn() }));
vi.mock("@/lib/soko-bot/small-model", () => ({ askSmallModel }));
const { requireDataTable } = vi.hoisted(() => ({ requireDataTable: vi.fn() }));
vi.mock("@/helpers/data-table", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/data-table")>()),
  requireDataTable,
}));

import {
  draftTableRowFromText,
  MAX_ROW_PROMPT_CHARS,
  tableRowFromAnswer,
} from "./data-table-row-from-text";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type ColumnType = Parameters<typeof tableRowFromAnswer>[0][number]["type"];
const column = (
  n: number,
  type: ColumnType,
  options: string[] = [],
  name = `Column ${n}`,
  description = "",
) => ({ id: id(n), name, description, type, options });
const tableColumn = (...args: Parameters<typeof column>) => ({
  ...column(...args),
  tableId: id(999),
  position: args[0],
  version: 1,
  width: null,
  wrap: null,
});
const actor = {
  workspaceId: "w",
  userId: "u",
  actorId: "u",
  actorKind: "user" as const,
};

beforeEach(() => {
  askSmallModel.mockReset();
  requireDataTable.mockReset();
});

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
        c5: ["A", "B", "A"],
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

  it("keeps a multiple-select option whose label holds a semicolon", () => {
    const options = ["Research; Development", "Sales"];
    expect(
      tableRowFromAnswer([column(1, "multiple_select", options)], {
        c0: ["Research; Development"],
      }),
    ).toEqual({ [id(1)]: ["Research; Development"] });
  });

  it("drops a multiple-select answer with an unknown option", () => {
    expect(
      tableRowFromAnswer([column(1, "multiple_select", ["A"])], {
        c0: ["A", "Z"],
      }),
    ).toEqual({});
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
      archivedAt: null,
      columns: [
        tableColumn(1, "text", [], "Name"),
        tableColumn(2, "number", [], "Seats"),
        tableColumn(3, "multiple_select", ["A"], "Tags"),
      ],
    });
    askSmallModel.mockResolvedValue({
      output: { c0: "Ada", c1: "twelve", c2: null },
      costUsd: 0,
    });
    await expect(
      draftTableRowFromText(actor, id(9), "Ada wants seats"),
    ).resolves.toEqual({ [id(1)]: "Ada" });
    expect(requireDataTable).toHaveBeenCalledWith(actor, id(9));
    const call = askSmallModel.mock.calls[0][0];
    expect(call.prompt).toContain("c0: Name (text)");
    expect(call.prompt).toContain("<text>\nAda wants seats\n</text>");
    expect(
      call.schema.safeParse({ c0: "x", c1: null, c2: ["A"] }).success,
    ).toBe(true);
    expect(call.schema.safeParse({ c0: "x", c1: null, c2: "A" }).success).toBe(
      false,
    );
  });

  it("refuses an archived table before calling the model", async () => {
    requireDataTable.mockResolvedValue({
      id: id(9),
      archivedAt: new Date(),
      columns: [tableColumn(1, "text")],
    });
    await expect(
      draftTableRowFromText(actor, id(9), "Ada"),
    ).rejects.toMatchObject({ status: 409 });
    expect(askSmallModel).not.toHaveBeenCalled();
  });

  it("refuses a table with no column it can fill", async () => {
    requireDataTable.mockResolvedValue({
      id: id(9),
      archivedAt: null,
      columns: [tableColumn(1, "last_updated")],
    });
    await expect(draftTableRowFromText(actor, id(9), "text")).rejects.toThrow(
      "This table has no columns to fill",
    );
    expect(askSmallModel).not.toHaveBeenCalled();
  });

  it("keeps the prompt under its cap for the largest table Core accepts", async () => {
    const options = Array.from({ length: 100 }, (_, i) =>
      `${i}`.padEnd(200, "o"),
    );
    requireDataTable.mockResolvedValue({
      id: id(9),
      archivedAt: null,
      columns: Array.from({ length: 100 }, (_, i) =>
        tableColumn(
          i + 1,
          "multiple_select",
          options,
          "n".repeat(100),
          "d".repeat(2000),
        ),
      ),
    });
    askSmallModel.mockResolvedValue({ output: {}, costUsd: 0 });
    await draftTableRowFromText(actor, id(9), "t".repeat(8000));
    const call = askSmallModel.mock.calls[0][0];
    expect(call.prompt.length + call.system.length).toBeLessThanOrEqual(
      MAX_ROW_PROMPT_CHARS,
    );
    expect(call.prompt).toContain("t".repeat(8000));
  });
});
