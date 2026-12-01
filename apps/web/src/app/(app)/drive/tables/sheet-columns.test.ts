import { expect, it } from "vitest";
import { detectColumnType } from "./sheet-columns";

it("detects the narrowest type that holds every value", () => {
  expect(detectColumnType(["1", "2.5", "-3"])).toBe("number");
  expect(detectColumnType(["2026-01-02", ""])).toBe("date");
  expect(detectColumnType(["TRUE", "false"])).toBe("checkbox");
  expect(detectColumnType(["1", "x"])).toBe("text");
  expect(detectColumnType(["", " "])).toBe("text");
});

import { detectColumn } from "./sheet-columns";

it("detects links, emails and a select from repeating labels", () => {
  expect(detectColumn(["https://a.com/1", "http://b.org"]).type).toBe("url");
  expect(detectColumn(["a@b.co", "c@d.io"]).type).toBe("email");
  const status = ["Open", "Done", "Open", "Done", "Blocked", "Open"];
  expect(detectColumn(status)).toEqual({
    type: "single_select",
    options: ["Open", "Done", "Blocked"],
  });
  expect(detectColumn(["a", "b", "c", "d", "e", "f"]).type).toBe("text");
});
