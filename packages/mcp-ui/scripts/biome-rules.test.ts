// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const biome = join(root, "node_modules/@biomejs/biome/bin/biome");

/** Lints `code` as a file in this package, so the package's Biome config applies. */
function lint(code: string) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ui-lint-probe-"));
  try {
    // Keep the real nested config without scanning the monorepo for each probe.
    mkdirSync(join(dir, "packages/mcp-ui/biome-plugins"), { recursive: true });
    mkdirSync(join(dir, "biome-plugins"));
    for (const path of [
      "biome.jsonc",
      "biome-plugins/no-double-cast.grit",
      "packages/mcp-ui/biome.json",
      "packages/mcp-ui/biome-plugins/no-raw-html.grit",
    ]) {
      copyFileSync(join(root, path), join(dir, path));
    }
    const probe = "packages/mcp-ui/probe.tsx";
    writeFileSync(join(dir, probe), code);
    const run = spawnSync(
      process.execPath,
      [biome, "lint", "--vcs-enabled=false", probe],
      { cwd: dir, encoding: "utf8" },
    );
    return { failed: run.status !== 0, output: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("raw HTML ban", () => {
  it.each([
    ["innerHTML", "export const f = (el: Element) => { el.innerHTML = 'x'; };"],
    ["outerHTML", "export const f = (el: Element) => { el.outerHTML = 'x'; };"],
    [
      "computed innerHTML",
      "export const f = (el: Element) => { el['innerHTML'] = 'x'; };",
    ],
    [
      "innerHTML in an object",
      "export const f = (el: Element) => Object.assign(el, { innerHTML: 'x' });",
    ],
    [
      "insertAdjacentHTML",
      "export const f = (el: Element) => el.insertAdjacentHTML('beforeend', 'x');",
    ],
    [
      "dangerouslySetInnerHTML",
      "export const F = () => <div dangerouslySetInnerHTML={{ __html: 'x' }} />;",
    ],
  ])("fails on %s", (_name, code) => {
    const result = lint(code);
    expect(result.failed).toBe(true);
    expect(result.output).toMatch(/ADR 0083|noDangerouslySetInnerHtml/);
  });

  it("passes plain text rendering", () => {
    const result = lint(
      "export const F = ({ text }: { text: string }) => <p>{text}</p>;\n",
    );
    expect(result.output).not.toMatch(/error/i);
    expect(result.failed).toBe(false);
  });
});
