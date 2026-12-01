import { expect, it } from "vitest";
import { detectColumnType } from "./sheet-columns";

it("detects the narrowest type that holds every value", () => {
  expect(detectColumnType(["1", "2.5", "-3"])).toBe("number");
  expect(detectColumnType(["2026-01-02", ""])).toBe("date");
  expect(detectColumnType(["TRUE", "false"])).toBe("checkbox");
  expect(detectColumnType(["1", "x"])).toBe("text");
  expect(detectColumnType(["", " "])).toBe("text");
});
