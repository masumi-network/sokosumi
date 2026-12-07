import { describe, expect, it } from "vitest";

import { combinedMarkdown } from "./drive-markdown-combine.service";

describe("combinedMarkdown", () => {
  it("puts each source under its title below the Document title and nests its headings two levels down", () => {
    expect(
      combinedMarkdown([
        { name: "Monday.md", text: "# Plan\n\nShip it.\n\n##### Deep\n" },
        { name: "notes.txt", text: "" },
      ]),
    ).toBe("## Monday\n\n### Plan\n\nShip it.\n\n###### Deep\n\n## notes\n");
  });

  it("leaves code blocks and level-six headings as written", () => {
    expect(
      combinedMarkdown([
        {
          name: "a.md",
          text: "```sh\n# comment\n```\n~~~\n## also code\n~~~\n###### Deep",
        },
      ]),
    ).toBe(
      "## a\n\n```sh\n# comment\n```\n~~~\n## also code\n~~~\n###### Deep\n",
    );
  });

  it("keeps the indentation of a source that starts with an indented code block", () => {
    expect(
      combinedMarkdown([
        { name: "a.md", text: "\n\n    npm test\n    # not a heading\n" },
      ]),
    ).toBe("## a\n\n    npm test\n    # not a heading\n");
  });

  it("closes a fence a source leaves open, so the next source is not code", () => {
    expect(
      combinedMarkdown([
        { name: "a.md", text: "````js\nconst a = 1;\n```\n" },
        { name: "b.md", text: "# B\n" },
      ]),
    ).toBe("## a\n\n````js\nconst a = 1;\n```\n````\n\n## b\n\n### B\n");
  });

  it("reads backticks after a backtick fence as inline code, so the next section stays a heading", () => {
    expect(
      combinedMarkdown([
        { name: "a.md", text: "```foo`bar\n" },
        { name: "b.md", text: "# B\n" },
      ]),
    ).toBe("## a\n\n```foo`bar\n\n## b\n\n### B\n");
  });

  it("reads Windows line endings", () => {
    expect(combinedMarkdown([{ name: "a.md", text: "# A\r\n\r\nx\r\n" }])).toBe(
      "## a\n\n### A\n\nx\n",
    );
  });
});
