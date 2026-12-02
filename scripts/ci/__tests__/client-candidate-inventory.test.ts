import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
  assertNoCandidateImports,
  CANDIDATE_INVENTORY_ROOTS,
  inventoryCandidateImports,
} from "../../../packages/database/scripts/client-candidate-inventory.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");

it("selects the uncached CI config tests for every candidate inventory root", () => {
  const { scripts } = JSON.parse(
    readFileSync(path.join(ROOT, "package.json"), "utf8"),
  );
  expect(scripts["ci:test"]).toBe("vitest run scripts/ci/");
  const filters = readFileSync(
    path.join(ROOT, ".github/js-paths-filter.yml"),
    "utf8",
  );
  const lines = filters.split("\nci-config:\n")[1].trim().split("\n");
  expect(lines).toHaveLength(1);
  const pattern: string = JSON.parse(lines[0].trim().slice(2));
  expect(pattern.startsWith("{") && pattern.endsWith("}")).toBe(true);
  const globs = pattern.slice(1, -1).split(",");
  for (const root of CANDIDATE_INVENTORY_ROOTS) {
    expect(globs).toContain(`${root}/**`);
  }
});

// It resolves every production module: ~13s locally, 35-38s on CI runners.
it("production modules resolve without reaching restricted client candidates", () => {
  assertNoCandidateImports(inventoryCandidateImports(ROOT));
}, 120_000);
