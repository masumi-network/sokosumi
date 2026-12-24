import { describe, expect, it } from "vitest";

import { MAILBOX_MAX_FILES_BYTES, mailboxFilesProblem } from "./mailbox-files";

const file = (name: string, size = 1) => ({ name, size });

describe("mailboxFilesProblem", () => {
  it("takes five files of exactly the limit together", () => {
    expect(
      mailboxFilesProblem([
        file("a.pdf", MAILBOX_MAX_FILES_BYTES - 4),
        file("b.svg"),
        file("c.ts"),
        file("d.json"),
        file("e.docx"),
      ]),
    ).toBeNull();
  });

  it.each([
    ["tooMany", Array.from({ length: 6 }, () => file("a.pdf"))],
    ["empty", [file("a.pdf"), file("b.pdf", 0)]],
    ["type", [file("setup.exe")]],
    ["type", [file("no-extension")]],
    ["type", [file("app.JS")]],
    ["type", [file("app.js ")]],
    ["tooLarge", [file("a.pdf", MAILBOX_MAX_FILES_BYTES), file("b.pdf")]],
  ])("names %s", (problem, files) => {
    expect(mailboxFilesProblem(files)).toBe(problem);
  });
});
