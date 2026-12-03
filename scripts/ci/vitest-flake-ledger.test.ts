import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { collectRun, rollLedger, summary } from "./vitest-flake-ledger";

test("counts failed repetitions, preserves their seeds, and carries 30 days of history", () => {
  const directory = mkdtempSync(join(tmpdir(), "vitest-flake-ledger-"));
  try {
    const suite = join(directory, "vitest-flake-samples-core");
    mkdirSync(suite);
    for (const seed of [101, 102, 103]) {
      writeFileSync(join(suite, `${seed}.exit`), "1\n");
      writeFileSync(
        join(suite, `${seed}.json`),
        JSON.stringify({
          success: false,
          numTotalTests: 4,
          testResults: [
            {
              name: join(directory, "apps/core/example.test.ts"),
              status: "failed",
              assertionResults: [
                {
                  fullName: "z sorts after checks",
                  status: "failed",
                  failureMessages: ["AssertionError: expected 1 to be 2"],
                },
                {
                  fullName: "checks | output",
                  status: "failed",
                  failureMessages: [
                    [
                      "AssertionError: expected 1 to be 2",
                      "AssertionError [ERR_ASSERTION]: expected 1 to be 2",
                      "Error: promise resolved instead of rejecting\n    at Assertion.__VITEST_REJECTS__ (file:///vitest/index.js:2181:33)",
                    ][seed - 101],
                  ],
                },
                {
                  fullName: "settles",
                  status: seed === 101 ? "failed" : "passed",
                  failureMessages: [
                    "TestTimeoutError: Test timed out in 5000ms.",
                  ],
                },
                {
                  fullName: "starts",
                  status: seed === 103 ? "passed" : "failed",
                  failureMessages: ["TypeError: missing client"],
                },
              ],
            },
          ],
        }),
      );
    }
    writeFileSync(join(suite, "104.exit"), "124\n");

    const run = collectRun(directory, directory, {
      id: "3",
      sha: "sample-sha",
      date: "2026-12-03T03:00:00Z",
    });
    expect(run.failures).toEqual([
      {
        file: "apps/core/example.test.ts",
        test: "checks | output",
        kind: "assertion",
        count: 3,
        seeds: [101, 102, 103],
      },
      expect.objectContaining({ test: "z sorts after checks", count: 3 }),
      expect.objectContaining({ test: "starts", kind: "error", count: 2 }),
      expect.objectContaining({ test: "settles", kind: "timeout", count: 1 }),
    ]);
    expect(run.problems).toContain(
      "core, seed 104: no usable Vitest report (exit 124)",
    );
    expect(run.problems).toContain("web: 0/3 exit records");

    const ledger = rollLedger(
      [
        { ...run, id: "1", date: "2026-11-02T03:00:00Z" },
        { ...run, id: "2", date: "2026-12-02T03:00:00Z" },
        run,
      ],
      run,
    );
    expect(ledger.map(({ id }) => id)).toEqual(["2", "3"]);
    expect(summary(run, ledger)).toContain(
      "| checks &#124; output | assertion | 101, 102, 103 | 3 | 2 |",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("merges nights retained during a failed restore back into the ledger", () => {
  const directory = mkdtempSync(join(tmpdir(), "vitest-flake-ledger-"));
  try {
    const earlier = {
      id: "earlier",
      sha: "old-sha",
      date: new Date(Date.now() - 172_800_000).toISOString(),
      samples: [],
      problems: [],
      failures: [],
    };
    const missed = {
      ...earlier,
      id: "missed",
      date: new Date(Date.now() - 86_400_000).toISOString(),
    };
    for (const [location, runs] of [
      ["previous-ledger", [earlier]],
      ["recovered-ledgers/123", [earlier, missed]],
    ] as const) {
      mkdirSync(join(directory, location), { recursive: true });
      writeFileSync(
        join(directory, location, "flake-ledger.json"),
        JSON.stringify({ runs }),
      );
    }
    const summaryFile = join(directory, "summary.md");
    spawnSync(process.execPath, ["scripts/ci/vitest-flake-ledger.ts"], {
      env: {
        ...process.env,
        GITHUB_RUN_ID: "current",
        GITHUB_STEP_SUMMARY: summaryFile,
        LEDGER_RESTORE_FAILED: "true",
        RUNNER_TEMP: directory,
      },
    });

    const { runs } = JSON.parse(
      readFileSync(join(directory, "flake-ledger.json"), "utf8"),
    );
    expect(runs.map(({ id }: { id: string }) => id)).toEqual([
      "earlier",
      "missed",
      "current",
    ]);
    expect(readFileSync(summaryFile, "utf8")).toContain(
      "- Could not restore all previous Vitest ledgers",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["{", '{"runs":[null]}'])(
  "writes a fresh ledger and reports an unusable previous ledger (%s)",
  (contents) => {
    const directory = mkdtempSync(join(tmpdir(), "vitest-flake-ledger-"));
    try {
      const previous = join(directory, "previous-ledger");
      mkdirSync(previous);
      writeFileSync(join(previous, "flake-ledger.json"), contents);
      const summaryFile = join(directory, "summary.md");
      const result = spawnSync(
        process.execPath,
        ["scripts/ci/vitest-flake-ledger.ts"],
        {
          env: {
            ...process.env,
            GITHUB_RUN_ID: "current",
            GITHUB_STEP_SUMMARY: summaryFile,
            RUNNER_TEMP: directory,
          },
          encoding: "utf8",
        },
      );

      expect(result.stderr).toBe("");
      expect(result.status).toBe(1);
      const { runs } = JSON.parse(
        readFileSync(join(directory, "flake-ledger.json"), "utf8"),
      );
      expect(runs).toEqual([
        expect.objectContaining({
          id: "current",
          problems: expect.arrayContaining([
            "Previous Vitest ledger is unusable",
          ]),
        }),
      ]);
      const markdown = readFileSync(summaryFile, "utf8");
      expect(markdown).toContain("No test failures reported");
      expect(markdown).toContain("- Previous Vitest ledger is unusable");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
