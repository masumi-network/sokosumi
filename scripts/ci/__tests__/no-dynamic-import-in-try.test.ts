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
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const biome = join(root, "node_modules/@biomejs/biome/bin/biome");

it("flags awaited imports that a Core catch can intercept", () => {
  const fixture = mkdtempSync(join(tmpdir(), "dynamic-import-lint-"));
  try {
    mkdirSync(join(fixture, "apps/core"), { recursive: true });
    mkdirSync(join(fixture, "biome-plugins"));
    for (const path of [
      "biome.jsonc",
      "apps/core/biome.json",
      "biome-plugins/no-dynamic-import-in-try.grit",
    ]) {
      copyFileSync(join(root, path), join(fixture, path));
    }

    const source = [
      'await import("outside");',
      "try {",
      '  const { render } = await import("renderer");',
      '  if (render) await (import("nested", { with: { type: "json" } }));',
      '  await import("optional").catch(handleImportError);',
      '  const pending = import("unawaited");',
      "  // biome-ignore lint/plugin/no-dynamic-import-in-try: The fixture checks line suppression.",
      '  await import("suppressed");',
      "} catch {",
      '  await import("catch-body");',
      "} finally {",
      '  await import("finally-body");',
      "}",
      'try { await import("try-finally"); } finally { cleanup(); }',
      "try {",
      '  await import("same");',
      "} catch {",
      '  await import("same");',
      "}",
      "try {",
      "  try {",
      "    doSomething();",
      "  } catch {",
      '    await import("outer-try");',
      "  }",
      "} catch {}",
      "try {",
      '  const { default: sharp } = await import("sharp");',
      '  await import("then").then((module) => module.default);',
      '  await import("handled-then").then(onLoaded, handleImportError);',
      '  runLater(async () => await import("arrow-expression"));',
      '  runLater(async () => { await import("arrow-body"); });',
      '  runLater(async function () { await import("function-body"); });',
      "  runLater(async () => {",
      '    try { await import("callback-own-catch"); } catch {}',
      "  });",
      '} catch { useFallback("#ffffff"); }',
    ].join("\n");

    writeFileSync(join(fixture, "apps/core/fixture.ts"), source);
    writeFileSync(join(fixture, "apps/fixture.ts"), source);
    const result = spawnSync(
      process.execPath,
      [
        biome,
        "lint",
        "--only=plugin",
        "--reporter=json",
        "--vcs-enabled=false",
        "apps",
      ],
      { cwd: fixture, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout, result.stderr).not.toBe("");
    const report = JSON.parse(result.stdout);
    expect(report.diagnostics).toEqual(
      [3, 4, 16, 24, 28, 29, 35].map((line) =>
        expect.objectContaining({
          category: "plugin",
          severity: "error",
          message: expect.stringContaining(
            "handle the import error explicitly",
          ),
          location: expect.objectContaining({
            path: "apps/core/fixture.ts",
            start: expect.objectContaining({ line }),
          }),
        }),
      ),
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
