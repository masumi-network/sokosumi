import { describe, expect, it } from "vitest";
import { parseTsv, serializeTsv } from "./sheet-clipboard";

describe("sheet clipboard", () => {
  it("round-trips quotes, tabs and multiline cells", () => {
    const rows = [
      ["a", 'say "hi"', "x\ty"],
      ["line1\nline2", "", "z"],
    ];
    expect(parseTsv(serializeTsv(rows))).toEqual(rows);
  });
  it("parses plain Excel TSV with CRLF and a trailing newline", () => {
    expect(parseTsv("1\t2\r\n3\t4\r\n")).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
  it("keeps empty cells", () => {
    expect(parseTsv("a\t\tc")).toEqual([["a", "", "c"]]);
  });
});
