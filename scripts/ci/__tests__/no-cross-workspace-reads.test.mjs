import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

// The `web` leg in .github/js-paths-filter.yml excludes apps/core/**, so a
// Core-only change never runs these tests. A test that reads a Core file
// belongs in scripts/ci/__tests__/, which `Test CI config` always runs.
it("Web and CMO tests do not read files under apps/core", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "apps/web", "apps/cmo", ":!apps/web/e2e"],
    { cwd: repoRoot, encoding: "utf8" },
  )
    .split("\0")
    .filter((file) => /\.test\.(ts|tsx|mts|mjs)$/.test(file));
  const offenders = files.filter((file) =>
    readFileSync(path.join(repoRoot, file), "utf8")
      .split("\n")
      .some(
        (line) => /apps\/core\//.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line),
      ),
  );
  expect(files.length).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});

// ci-config is one brace pattern, so `every` and `some` agree on it.
it("a Core-only change runs Test CI config, which holds the parity test", () => {
  const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");
  const filter = readFileSync(
    path.join(repoRoot, ".github/js-paths-filter.yml"),
    "utf8",
  ).match(/^ci-config:\n  - "(.*)"$/m);
  expect(filter).not.toBeNull();
  expect(
    picomatch(filter[1], { dot: true })(
      "apps/core/src/lib/image-studio/talking-video.ts",
    ),
  ).toBe(true);
});
