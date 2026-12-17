// @vitest-environment node
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildViews, inlineAssets, viewIds } from "./build.ts";

describe("inlineAssets", () => {
  it("inlines the module script and the stylesheet", () => {
    const html = [
      "<head>",
      '<script type="module" crossorigin src="/assets/index.js"></script>',
      '<link rel="stylesheet" crossorigin href="/assets/index.css">',
      "</head>",
    ].join("");

    expect(
      inlineAssets(html, {
        "/assets/index.js": 'console.log("$&", "</script>")',
        "/assets/index.css": "body{color:red}",
      }),
    ).toBe(
      [
        "<head>",
        '<script type="module">console.log("$&", "<\\/script>")</script>',
        "<style>body{color:red}</style>",
        "</head>",
      ].join(""),
    );
  });

  it("fails on a script that would end early in HTML", () => {
    expect(() =>
      inlineAssets('<script type="module" src="/a.js"></script>', {
        "/a.js": 'const s = "<!--<script>";',
      }),
    ).toThrow(/<!--/);
  });

  it("fails on an asset it cannot inline", () => {
    expect(() =>
      inlineAssets('<img src="/assets/logo.png">', {
        "/assets/logo.png": "",
      }),
    ).toThrow(/logo\.png/);
  });
});

describe("buildViews", () => {
  const outDir = mkdtempSync(join(tmpdir(), "mcp-ui-build-"));
  const ids = viewIds();

  beforeAll(() => buildViews(outDir), 120_000);
  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  it("finds the views and nothing else in src/views", () => {
    expect(ids).toContain("tasks-board");
    expect(ids.every((id) => !id.startsWith("."))).toBe(true);
  });

  it("emits one self-contained HTML file per view", () => {
    expect(readdirSync(join(outDir, "views")).sort()).toEqual(
      ids.map((id) => `${id}.html`).sort(),
    );
    for (const id of ids) {
      const html = readFileSync(join(outDir, "views", `${id}.html`), "utf8");
      expect(html).toMatch(/<script type="module">/);
      expect(html).toMatch(/<style>/);
      expect(html).not.toMatch(/\s(src|href)=/);
      expect(html).not.toMatch(/<link\b/);
    }
  });

  it("embeds Inter in every view, so no font is fetched", () => {
    for (const id of ids) {
      const html = readFileSync(join(outDir, "views", `${id}.html`), "utf8");
      // A WOFF2 file starts with "wOF2", "d09GMg" in base64.
      expect(html, id).toContain("data:font/woff2;base64,d09GMg");
      expect(html, id).not.toMatch(/@font-face/);
    }
  });

  // Each view ships React, zod and the MCP client (about 465 KB in Nov 2026).
  // Raise this only on purpose: every byte is in Core's bundle and every read.
  it("keeps every view under the 600 KB size budget", () => {
    for (const id of ids) {
      const { size } = statSync(join(outDir, "views", `${id}.html`));
      expect(size, `${id}.html bytes`).toBeLessThan(600_000);
    }
  });

  it("exports the registry with hashed URIs and the typed ids", async () => {
    const { MCP_UI } = await import(join(outDir, "index.js"));
    const sokosumi = ids.filter((id) => !id.startsWith("cmo-"));

    expect(Object.keys(MCP_UI).sort()).toEqual([...sokosumi].sort());
    for (const id of sokosumi) {
      expect(MCP_UI[id].uri).toMatch(
        new RegExp(`^ui://sokosumi/${id}\\.[0-9a-f]{8}\\.html$`),
      );
      expect(MCP_UI[id].html).toBe(
        readFileSync(join(outDir, "views", `${id}.html`), "utf8"),
      );
    }
    expect(readFileSync(join(outDir, "index.d.ts"), "utf8")).toContain(
      `export type UiId = ${sokosumi.map((id) => JSON.stringify(id)).join(" | ")};`,
    );
  });

  // CMO's server never names Sokosumi (ADR 0088): its views get their own
  // registry and `ui://cmo/` URIs.
  it("exports CMO's views apart, under ui://cmo/", async () => {
    const { CMO_MCP_UI } = await import(join(outDir, "index.js"));
    const cmo = ids
      .filter((id) => id.startsWith("cmo-"))
      .map((id) => id.slice("cmo-".length));

    expect(cmo).toContain("today");
    expect(Object.keys(CMO_MCP_UI).sort()).toEqual([...cmo].sort());
    for (const id of cmo) {
      expect(CMO_MCP_UI[id].uri).toMatch(
        new RegExp(`^ui://cmo/${id}\\.[0-9a-f]{8}\\.html$`),
      );
      expect(CMO_MCP_UI[id].html).toBe(
        readFileSync(join(outDir, "views", `cmo-${id}.html`), "utf8"),
      );
      expect(CMO_MCP_UI[id].html, id).not.toMatch(/sokosumi/i);
    }
    expect(readFileSync(join(outDir, "index.d.ts"), "utf8")).toContain(
      `export type CmoUiId = ${cmo.map((id) => JSON.stringify(id)).join(" | ")};`,
    );
  });
});
