#!/usr/bin/env node
// Picks the Playwright journeys `Web journeys (changed)` runs on a pull
// request (.github/workflows/web-e2e-journeys.yml). Usage:
//   node scripts/ci/select-changed-journeys.mjs <base-sha>
// Writes `files` (space-separated, relative to apps/web) to GITHUB_OUTPUT;
// empty means the job runs nothing and stays green.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

/** Inputs of the job besides the specs: support files no spec imports, the
 * Playwright config and the workflows. Keep in step with the `e2e` filter in
 * .github/js-paths-filter.yml. */
export const E2E_INPUTS = [
  "apps/web/e2e",
  "apps/web/playwright.config.ts",
  ".github/workflows/web-e2e-journeys.yml",
  ".github/workflows/web-e2e.yml",
  ".github/js-paths-filter.yml",
];

/** Run when the changed files reach no spec or too many: the fixture's own
 * check and the signed-out smoke, together under a minute. */
export const DEFAULT_JOURNEYS = ["e2e/fixtures.spec.ts", "e2e/smoke.spec.ts"];

/**
 * @param {{ affected: string[], changed: string[], cap: number }} input
 *   `affected`: specs `--only-changed` lists, relative to apps/web.
 *   `changed`: added, modified or renamed E2E_INPUTS, relative to the root.
 * @returns {{ files: string[], note: string }}
 */
export function selectJourneys({ affected, changed, cap }) {
  if (changed.length === 0) {
    return { files: [], note: "No journey to run: the change only deletes." };
  }
  if (affected.length === 0) {
    return {
      files: DEFAULT_JOURNEYS,
      note: "No spec imports the changed files; running the default journeys.",
    };
  }
  if (affected.length <= cap) return { files: affected, note: "" };
  const specs = changed
    .filter((file) => /^apps\/web\/e2e\/.+\.spec\.ts$/.test(file))
    .map((file) => file.slice("apps/web/".length));
  if (specs.length === 0) {
    return {
      files: DEFAULT_JOURNEYS,
      note: `${affected.length} journeys import changed files, above the cap of ${cap}; running the default journeys. The nightly runs the rest.`,
    };
  }
  if (specs.length <= cap) {
    return {
      files: specs,
      note: `${affected.length} journeys import changed files, above the cap of ${cap}; running only the changed spec files.`,
    };
  }
  return {
    files: [],
    note: `${specs.length} changed spec files exceed the cap of ${cap}; the nightly runs them.`,
  };
}

function main(base) {
  const root = path.resolve(import.meta.dirname, "../..");
  const list = spawnSync(
    "pnpm",
    [
      "--filter=web",
      "exec",
      "playwright",
      "test",
      "--list",
      "--reporter=json",
      "--pass-with-no-tests",
      `--only-changed=${base}`,
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (list.status !== 0) {
    process.stderr.write(list.stderr);
    throw new Error(`playwright --list exited ${list.status}`);
  }
  const report = JSON.parse(list.stdout);
  const affected = [
    ...new Set((report.suites ?? []).map((suite) => `e2e/${suite.file}`)),
  ];
  const changed = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=AMR", base, "--", ...E2E_INPUTS],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  const { files, note } = selectJourneys({
    affected,
    changed,
    cap: Number(process.env.CHANGED_JOURNEYS_CAP ?? 5),
  });
  // The workflow splits the list on spaces into Playwright arguments.
  for (const file of files) {
    if (!/^e2e\/[\w./-]+\.spec\.ts$/.test(file)) {
      throw new Error(`Unexpected journey path: ${JSON.stringify(file)}`);
    }
  }
  const summary = `${note ? `${note}\n\n` : ""}Changed journeys: ${files.join(", ") || "none"}\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `files=${files.join(" ")}\n`);
  }
}

if (import.meta.main) main(process.argv[2]);
