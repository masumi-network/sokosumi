import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";

import {
  DEFAULT_JOURNEYS,
  selectJourneys,
} from "../select-changed-journeys.mjs";

const spec = (name) => `e2e/${name}.spec.ts`;
const changedSpec = (name) => `apps/web/${spec(name)}`;
const specs = (count) =>
  Array.from({ length: count }, (_, index) => spec(`s${index}`));

describe("Web journeys (changed) selection", () => {
  it("runs the specs Playwright lists up to the cap", () => {
    const { files } = selectJourneys({
      affected: [spec("tasks")],
      changed: [changedSpec("tasks")],
      cap: 5,
    });
    assert.deepEqual(files, [spec("tasks")]);
  });

  it("runs nothing, and stays green, when the change only deletes", () => {
    assert.deepEqual(
      selectJourneys({ affected: [], changed: [], cap: 5 }).files,
      [],
    );
  });

  it("runs the defaults for files no spec imports", () => {
    for (const file of [
      "apps/web/e2e/global-setup.ts",
      "apps/web/playwright.config.ts",
      ".github/workflows/web-e2e-journeys.yml",
    ]) {
      const { files } = selectJourneys({
        affected: [],
        changed: [file],
        cap: 5,
      });
      assert.deepEqual(files, DEFAULT_JOURNEYS, file);
    }
  });

  it("falls back to changed spec files, then defaults, above the cap", () => {
    const affected = specs(73);
    assert.deepEqual(
      selectJourneys({
        affected,
        changed: ["apps/web/e2e/fixtures.ts", changedSpec("tasks")],
        cap: 5,
      }).files,
      [spec("tasks")],
    );
    assert.deepEqual(
      selectJourneys({
        affected,
        changed: ["apps/web/e2e/fixtures.ts"],
        cap: 5,
      }).files,
      DEFAULT_JOURNEYS,
    );
    assert.deepEqual(
      selectJourneys({
        affected,
        changed: specs(6).map((file) => `apps/web/${file}`),
        cap: 5,
      }).files,
      [],
    );
  });

  it("defaults to journeys that exist", () => {
    for (const file of DEFAULT_JOURNEYS) {
      readFileSync(
        path.resolve(import.meta.dirname, "../../../apps/web", file),
      );
    }
  });

  it("skips the stack and passes paths through env on an empty selection", () => {
    const workflow = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../.github/workflows/web-e2e-journeys.yml",
      ),
      "utf8",
    );
    const gate =
      "if: ${{ !inputs.changed-only || steps.select.outputs.files != '' }}";
    assert.equal(workflow.split(gate).length - 1, 4);
    assert.ok(workflow.includes("JOURNEYS: ${{ steps.select.outputs.files }}"));
    assert.ok(!/run: .*\$\{\{ steps\.select/.test(workflow));
  });
});
