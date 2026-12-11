import { appendFileSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { JsonTestResults } from "vitest/node";

const SUITES = ["core", "web"];
const REPETITIONS = 3;
const LEDGER_DAYS = 30;

interface Failure {
  file: string;
  test: string;
  kind: "timeout" | "assertion" | "error";
  seeds: number[];
  count: number;
}

interface Run {
  id: string;
  sha: string;
  date: string;
  samples: { suite: string; seed: number; tests: number }[];
  problems: string[];
  failures: Failure[];
}

function failureKind(messages: string[]): Failure["kind"] {
  if (
    messages.some((message) =>
      /^(?:(?:Test|Hook)?TimeoutError:|(?:Error: )?(?:Test|Hook) timed out\b)/m.test(
        message,
      ),
    )
  ) {
    return "timeout";
  }
  return messages.some((message) =>
    /^(?:AssertionError(?: \[[^\]]+\])?:|\s+at Assertion\.__VITEST_(?:RESOLVES|REJECTS)__\b)/m.test(
      message,
    ),
  )
    ? "assertion"
    : "error";
}

export function collectRun(
  samplesDir: string,
  workspace: string,
  metadata: Pick<Run, "id" | "sha" | "date">,
): Run {
  const samples: Run["samples"] = [];
  const problems: string[] = [];
  const failures = new Map<string, Failure>();

  for (const suite of SUITES) {
    const suiteDir = join(samplesDir, `vitest-flake-samples-${suite}`);
    const exitFiles = globSync("*.exit", { cwd: suiteDir });
    if (exitFiles.length !== REPETITIONS) {
      problems.push(
        `${suite}: ${exitFiles.length}/${REPETITIONS} exit records`,
      );
    }
    for (const exitFile of exitFiles) {
      const seed = Number.parseInt(exitFile, 10);
      const exit = readFileSync(join(suiteDir, exitFile), "utf8").trim();
      const label = `${suite}, seed ${seed}`;
      let report: JsonTestResults;
      try {
        report = JSON.parse(
          readFileSync(join(suiteDir, `${seed}.json`), "utf8"),
        );
        if (!Array.isArray(report.testResults)) {
          throw new Error("missing testResults");
        }
      } catch {
        problems.push(`${label}: no usable Vitest report (exit ${exit})`);
        continue;
      }

      samples.push({ suite, seed, tests: report.numTotalTests });
      if (exit !== "0" && (exit !== "1" || report.success)) {
        problems.push(`${label}: Vitest exited ${exit}, see the sample log`);
      }
      for (const result of report.testResults) {
        const file = relative(workspace, result.name);
        const failed = result.assertionResults.filter(
          (test) => test.status === "failed",
        );
        if (result.status === "failed" && (result.message || !failed.length)) {
          problems.push(`${label}: file-level failure in ${file}`);
        }
        for (const test of failed) {
          const kind = failureKind(test.failureMessages ?? []);
          const key = JSON.stringify([file, test.fullName, kind]);
          const failure = failures.get(key) ?? {
            file,
            test: test.fullName,
            kind,
            seeds: [],
            count: 0,
          };
          if (!failure.seeds.includes(seed)) {
            failure.seeds.push(seed);
            failure.count++;
          }
          failures.set(key, failure);
        }
      }
    }
  }

  return {
    ...metadata,
    samples,
    problems,
    failures: [...failures.values()].sort(
      (a, b) =>
        b.count - a.count ||
        a.file.localeCompare(b.file) ||
        a.test.localeCompare(b.test) ||
        a.kind.localeCompare(b.kind),
    ),
  };
}

export function rollLedger(previous: Run[], run: Run): Run[] {
  const cutoff = Date.parse(run.date) - LEDGER_DAYS * 86_400_000;
  return [
    ...previous.filter(
      (entry) => entry.id !== run.id && Date.parse(entry.date) > cutoff,
    ),
    run,
  ];
}

function tableCell(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[&<>|`*_~[\]\\]/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function summary(run: Run, ledger: Run[]): string {
  const rows = run.failures.map((failure) => {
    const runsSeen = ledger.filter((entry) =>
      entry.failures.some(
        (seen) => seen.file === failure.file && seen.test === failure.test,
      ),
    ).length;
    return `| ${tableCell(failure.file)} | ${tableCell(failure.test)} | ${failure.kind} | ${failure.seeds.join(", ")} | ${failure.count} | ${runsSeen} |`;
  });
  return [
    "## Vitest flake hunt",
    "",
    `${run.samples.length}/${SUITES.length * REPETITIONS} sample reports, ${run.failures.length} failure rows. Counts are repetitions with the given failure kind.`,
    "",
    "| File | Test | Kind | Seeds | Count | Runs seen in ledger |",
    "| --- | --- | --- | --- | ---: | ---: |",
    ...(rows.length
      ? rows
      : ["| — | No test failures reported | — | — | 0 | — |"]),
    "",
    ...run.problems.map((problem) => `- ${tableCell(problem)}`),
    "",
  ].join("\n");
}

if (import.meta.main) {
  const temp = process.env.RUNNER_TEMP ?? "";
  const run = collectRun(join(temp, "flake-samples"), process.cwd(), {
    id: process.env.GITHUB_RUN_ID ?? "",
    sha: process.env.GITHUB_SHA ?? "",
    date: new Date().toISOString(),
  });
  if (process.env.LEDGER_RESTORE_FAILED === "true") {
    run.problems.push("Could not restore all previous Vitest ledgers");
  }
  const previous = new Map<string, Run>();
  const previousFiles = globSync(
    [
      "previous-ledger/flake-ledger.json",
      "recovered-ledgers/*/flake-ledger.json",
    ],
    { cwd: temp },
  );
  for (const previousFile of previousFiles) {
    try {
      const { runs } = JSON.parse(
        readFileSync(join(temp, previousFile), "utf8"),
      ) as {
        runs: Run[];
      };
      if (
        !Array.isArray(runs) ||
        !runs.every(
          (entry) =>
            typeof entry?.id === "string" &&
            typeof entry.date === "string" &&
            Number.isFinite(Date.parse(entry.date)) &&
            Array.isArray(entry.failures) &&
            entry.failures.every(
              (failure) =>
                typeof failure?.file === "string" &&
                typeof failure.test === "string",
            ),
        )
      ) {
        throw new Error("invalid ledger history");
      }
      for (const entry of runs) previous.set(entry.id, entry);
    } catch {
      run.problems.push("Previous Vitest ledger is unusable");
    }
  }
  const runs = rollLedger(
    [...previous.values()].sort((a, b) => a.date.localeCompare(b.date)),
    run,
  );
  writeFileSync(
    join(temp, "flake-ledger.json"),
    `${JSON.stringify({ runs }, null, 2)}\n`,
  );
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY ?? "/dev/stdout",
    summary(run, runs),
  );
  if (run.problems.length > 0) {
    process.exitCode = 1;
  }
}
