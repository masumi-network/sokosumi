import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDocumentState } from "./markdown-roundtrip";

const root = resolve(__dirname, "../../../../..");

/** What the file would contain if saved straight after opening. */
function roundTrip(text: string): string {
  return createDocumentState(text).sliceDoc();
}

function markdownFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) markdownFiles(path, out);
    else if (name.endsWith(".md")) out.push(path);
  }
  return out;
}

describe("markdown round trip", () => {
  const corpus = [
    ...markdownFiles(join(root, "docs")),
    ...markdownFiles(join(root, "apps/web")),
  ].slice(0, 60);

  it("has a real corpus", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(30);
  });

  it.each(corpus.map((p) => [p.replace(root, "")]))("%s is unchanged", (p) => {
    const text = readFileSync(join(root, p), "utf8");
    expect(roundTrip(text)).toBe(text);
  });

  it.each([
    ["crlf", "# T\r\n\r\ntext\r\n"],
    ["trailing spaces", "line  \nnext \t\n"],
    ["tabs", "- a\n\t- b\n\t\t- c\n"],
    ["tables", "| a | b |\n|:--|--:|\n| 1 | 2 |\n"],
    ["html block", "<div>\n  <b>x</b>\n</div>\n\ntext"],
    ["footnote", "text[^1]\n\n[^1]: note\n"],
    ["front matter", "---\ntitle: x\ntags: [a]\n---\n\n# Hi"],
    ["no final newline", "a"],
    ["empty", ""],
    ["nested lists", "1. a\n   - b\n     - [ ] c\n2. d\n"],
  ])("edge case: %s", (_name, text) => {
    expect(roundTrip(text)).toBe(text);
  });
});
