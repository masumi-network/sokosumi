import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { describe, expect, it } from "vitest";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("vercel.json"));

describe("Vercel deploy config", () => {
  it("installs nothing, for the project and for every function", () => {
    expect(config.installCommand).toBe("");
    // @vercel/node ignores the line above and installs the whole monorepo.
    expect(config.functions["api/*.js"].installCommand).toBe("");
  });

  it("names a build command, so Vercel does not pick `turbo run build`", () => {
    expect(config.buildCommand).toMatch(/^echo /);
  });

  it("has no dependency the skipped install would have provided", () => {
    expect(JSON.parse(read("package.json")).dependencies).toBeUndefined();
    const imports = readdirSync(new URL("../api/", import.meta.url)).flatMap(
      (file) =>
        [
          ...read(`api/${file}`).matchAll(
            /(?:require\(|import\(|from )\s*["']([^"']+)["']/g,
          ),
        ].map((match) => match[1]),
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(
        specifier.startsWith("./") ||
          builtinModules.includes(specifier.replace(/^node:/, "")),
        specifier,
      ).toBe(true);
    }
  });
});
