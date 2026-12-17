// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CMO_GLOBALS = new URL(
  "../../../../apps/cmo/src/app/globals.css",
  import.meta.url,
);
const VIEW_TOKENS = new URL("./tokens.css", import.meta.url);

/** The custom properties declared directly in the block that opens with `head`. */
function declarations(css: string, head: string): Map<string, string> {
  const start = css.indexOf(`\n${head} {`);
  if (start === -1) throw new Error(`No "${head} {" block`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//g, "");
  return new Map(
    [...withoutComments.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1],
      match[2].replace(/\s+/g, " ").trim(),
    ]),
  );
}

describe("CMO tokens", () => {
  it("match apps/cmo's values", () => {
    const ours = declarations(readFileSync(VIEW_TOKENS, "utf8"), ":root");
    const theirs = declarations(
      readFileSync(CMO_GLOBALS, "utf8"),
      ":root,\n.theme-scope",
    );

    expect(ours.size).toBeGreaterThan(30);
    for (const [name, value] of ours) {
      expect({ name, value }).toEqual({ name, value: theirs.get(name) });
    }
  });
});
