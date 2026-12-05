import { expect, it } from "vitest";
import { documentBody } from "./document-body";

it("leaves YAML front matter out", () => {
  expect(
    documentBody("---\ntitle: Plan\ntags: [a, b]\n---\n\n# Plan\n\nShip it.\n"),
  ).toBe("# Plan\n\nShip it.\n");
});

it("reads nested keys, list items and comments as front matter", () => {
  expect(
    documentBody(
      "---\n# owner notes\nowner:\n  name: Mara\ntags:\n  - launch\n---\n# Plan\n",
    ),
  ).toBe("# Plan\n");
});

it("keeps two horizontal rules and everything between them", () => {
  const markdown = "---\n\n# Plan\n\n---\n\nShip it.\n";
  expect(documentBody(markdown)).toBe(markdown);
});

it("keeps a paragraph set between two rules without blank lines", () => {
  const markdown = "---\nIntro para.\n---\n\nShip it.\n";
  expect(documentBody(markdown)).toBe(markdown);
});

it("keeps a Document without front matter as it is", () => {
  expect(documentBody("# Plan\n\n---\n\nShip it.\n")).toBe(
    "# Plan\n\n---\n\nShip it.\n",
  );
});

it("keeps a heading set between two rules", () => {
  const markdown = "---\n# Plan\n---\n\nShip it.\n";
  expect(documentBody(markdown)).toBe(markdown);
});

it("keeps a quote set between two rules", () => {
  const markdown = "---\n> Note: Keep this paragraph.\n---\n\nShip it.\n";
  expect(documentBody(markdown)).toBe(markdown);
});

it("keeps Markdown lines that only look like keys", () => {
  for (const line of ["* Note: x", "+ Note: x", "1. Note: x", "[Note]: x"]) {
    const markdown = `---\n${line}\n---\n\nShip it.\n`;
    expect(documentBody(markdown)).toBe(markdown);
  }
});

it("still leaves out front matter with dashed and dotted keys", () => {
  expect(
    documentBody(
      "---\nreview-date: 2026-02-20\nowner.name: Mara\n---\n\nShip it.\n",
    ),
  ).toBe("Ship it.\n");
});
