import type { TableColumn } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import {
  defaultTemplate,
  documentNames,
  fillTemplate,
  unknownPlaceholders,
} from "./table-merge";

const columns = [
  { id: "c1", name: "Name", type: "text" },
  { id: "c2", name: "Course", type: "text" },
  { id: "c3", name: "Tags", type: "multiple_select" },
] as TableColumn[];

describe("fillTemplate", () => {
  it("puts each row's cell text where its column is named, ignoring case and spaces", () => {
    expect(
      fillTemplate(
        "Dear {{Name}}, you passed {{ course }} ({{Tags}}).",
        columns,
        {
          c1: "Ada",
          c2: "Maths",
          c3: ["gold", "early"],
        },
      ),
    ).toBe("Dear Ada, you passed Maths (gold; early).");
  });

  it("leaves an empty cell empty and an unknown placeholder as written", () => {
    expect(fillTemplate("{{Name}}|{{Nope}}", columns, { c1: null })).toBe(
      "|{{Nope}}",
    );
  });
});

describe("columnNamed", () => {
  it("prefers the column whose name matches exactly", () => {
    const both = [
      { id: "a", name: "Name", type: "text" },
      { id: "b", name: "name", type: "text" },
    ] as TableColumn[];
    expect(fillTemplate("{{name}}", both, { a: "first", b: "second" })).toBe(
      "second",
    );
  });
});

describe("unknownPlaceholders", () => {
  it("lists each placeholder that names no column, once", () => {
    expect(
      unknownPlaceholders("{{Name}} {{Cours}} {{Cours}} {{x}}", columns),
    ).toEqual(["Cours", "x"]);
  });
});

describe("defaultTemplate", () => {
  it("heads with the first column and lists the rest", () => {
    expect(defaultTemplate(columns)).toBe(
      "# {{Name}}\n\n**Course:** {{Course}}\n\n**Tags:** {{Tags}}\n",
    );
  });
});

describe("documentNames", () => {
  it("makes safe, unique Markdown names and falls back for empty cells", () => {
    expect(documentNames(["Ada", "a/b", "", "ada", "Ada"], "Document")).toEqual(
      ["Ada.md", "a-b.md", "Document 3.md", "ada (2).md", "Ada (3).md"],
    );
  });

  it("keeps names apart that Files would store under one path", () => {
    expect(documentNames(["张伟", "李娜"], "Row")).toEqual([
      "张伟 (Row 1).md",
      "李娜 (Row 2).md",
    ]);
    expect(documentNames(["Ada Lovelace", "Ada_Lovelace"], "Row")).toEqual([
      "Ada Lovelace.md",
      "Ada_Lovelace (2).md",
    ]);
  });
});
