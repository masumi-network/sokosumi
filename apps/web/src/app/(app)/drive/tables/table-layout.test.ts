import { describe, expect, it } from "vitest";
import { columnWidth } from "./table-layout";

describe("column width", () => {
  it("uses the saved width, else the type's default", () => {
    expect(columnWidth({ type: "text", width: 312 })).toBe(312);
    expect(columnWidth({ type: "long_text", width: null })).toBe(320);
    expect(columnWidth({ type: "number", width: null })).toBe(120);
  });
});
