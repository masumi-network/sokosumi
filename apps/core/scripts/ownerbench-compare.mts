/**
 * A candidate version against the baseline on the owner benchmark, and
 * whether the fleet-move bar holds on the dev set and on the held-out set
 * (both must). Dev journeys print side by side; the held-out set prints
 * totals and a verdict only. Run both from the same code; only the versions
 * differ. See docs/agents/evals.md.
 *
 *   pnpm --filter @sokosumi/core exec tsx scripts/ownerbench-compare.mts baseline.json candidate.json --holdout FILE
 *
 * Each report is `evals:local --plan --ownerbench --holdout FILE --json-out FILE`.
 * The held-out file says which journeys the set holds; without it the
 * held-out half can't be checked and the bar is not met.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { holdoutJourneys } from "../src/services/evals/ownerbench/holdout";
import { OWNER_JOURNEYS } from "../src/services/evals/ownerbench/journeys";
import {
  invalidRunReason,
  type ParityReport,
} from "../src/services/evals/ownerbench/parity";
import {
  MIN_REGRESSION_SET,
  type Paired,
  type SplitSet,
  splitBarBySet,
} from "../src/services/evals/ownerbench/split-bar";
import {
  tokenCoverage,
  type VersionDelta,
  versionDeltaBySet,
} from "../src/services/evals/ownerbench/version-delta";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    holdout: { type: "string" },
    /** The control run again on the same code (A/A): the split bar's noise floor. */
    aa: { type: "string" },
    /** Journeys graduated to the regression set, comma-separated. */
    graduated: { type: "string" },
  },
});
const [baselinePath, candidatePath] = positionals;
if (!baselinePath || !candidatePath) {
  console.error(
    "Usage: ownerbench-compare.mts baseline.json candidate.json --holdout FILE",
  );
  process.exit(1);
}
const read = async (path: string) => {
  const report = JSON.parse(await readFile(path, "utf8")) as ParityReport;
  const invalid = invalidRunReason(report);
  if (invalid) {
    console.error(`${path} is not a valid run (${invalid}); not compared.`);
    process.exit(2);
  }
  return report;
};
const sets = versionDeltaBySet(
  await read(baselinePath),
  await read(candidatePath),
  OWNER_JOURNEYS.map((journey) => journey.id),
  holdoutJourneys(values.holdout).map((journey) => journey.id),
);

const percent = (share: number | null) =>
  share === null ? "?" : `${Math.round(share * 100)}%`;

function totalsLine(label: string, totals: VersionDelta["baseline"]) {
  return `${label}: ${totals.passed} passed every repeat (pass^k), ${totals.incomplete} incomplete (${totals.standIn} stand-in Jev repeat(s) excluded), pass^1 ${percent(totals.passRate)}, ${Number(totals.stepsPassed.toFixed(1))} steps right, ${totals.inputTokensPerTurn ?? "?"} input tokens per turn, ${usd(totals.pricedUsdPerTurn)} per turn at list price (the bar's cost, B6), ${usd(totals.pricedUsdPerPass)} per passed journey (R10-B)`;
}

/** List-price cost per turn, in micro-dollars for readability. */
const usd = (value: number | null) =>
  value === null ? "$?" : `$${(value * 1_000_000).toFixed(0)}µ`;

function summary(delta: VersionDelta, environmentProblem: string | null) {
  const coverage = tokenCoverage(delta);
  console.log(totalsLine("baseline", delta.baseline));
  console.log(totalsLine("candidate", delta.candidate));
  console.log(
    `${delta.rows.filter((row) => row.regressed).length} journey(s) passed before and fail now; tokens measured on ${coverage.measured} of ${coverage.total}`,
  );
  if (environmentProblem) {
    console.log(
      `Not comparable (${environmentProblem}); bar NOT met on this set.`,
    );
  } else {
    console.log(
      delta.meetsBar ? "Bar met on this set." : "Bar NOT met on this set.",
    );
  }
}

console.log("## Dev journeys");
const cell = (side: VersionDelta["rows"][number]["baseline"]) =>
  side
    ? `${side.status} ${side.stepsPassed} steps, ${side.inputTokensPerTurn ?? "?"} tok/turn, ${usd(side.pricedUsdPerTurn)}/turn`
    : "-";
for (const row of sets.dev.rows)
  console.log(
    [
      row.caseId,
      cell(row.baseline),
      cell(row.candidate),
      row.regressed ? "REGRESSED" : "",
    ].join("\t"),
  );
summary(sets.dev, sets.environmentProblem);

// Totals and a verdict only: a held-out journey's id or wording here would
// show builders what the set asks.
if (sets.holdout) {
  console.log(
    `\n## Held-out journeys (${sets.holdout.rows.length}, ids not shown)`,
  );
  summary(sets.holdout, sets.environmentProblem);
} else
  console.log(
    values.holdout
      ? "\nThe reports hold no held-out journeys: the bar cannot be met."
      : "\nNo --holdout file: the held-out set can't be checked and the bar is not met.",
  );
if (sets.environmentProblem)
  console.log(`\nNot comparable: ${sets.environmentProblem}.`);
console.log(
  sets.meetsBar
    ? "\nBenchmark bar met on both sets."
    : "\nBenchmark bar NOT met.",
);

// B7: the split bar, beside the old one. The baseline is the control; --aa
// is the control run again on the same code, whose gap is the noise floor.
const split = splitBarBySet({
  baselines: [
    await read(baselinePath),
    ...(values.aa ? [await read(values.aa)] : []),
  ],
  candidate: await read(candidatePath),
  devJourneyIds: OWNER_JOURNEYS.map((journey) => journey.id),
  holdoutJourneyIds: holdoutJourneys(values.holdout).map(
    (journey) => journey.id,
  ),
  graduated: values.graduated?.split(",").map((id) => id.trim()),
});

function pairedLine(label: string, paired: Paired) {
  const noise =
    paired.noise === null ? "no A/A run" : `A/A gap ${paired.noise}`;
  return `${label}: control ${paired.control}, candidate ${paired.candidate}, gain ${paired.gain} (${noise}) → ${paired.verdict}`;
}

/** Ids for the dev set; the held-out set shows counts only. */
function splitSummary(set: SplitSet, showIds: boolean) {
  const names = (ids: string[]) =>
    showIds && ids.length ? `: ${ids.join(", ")}` : "";
  const gate = set.regression.gates
    ? "gates"
    : `shown, not gating (under ${MIN_REGRESSION_SET} journeys)`;
  console.log(
    `regression set ${set.regression.ids.length} (${gate})${names(set.regression.ids)}`,
  );
  console.log(
    `  dropped ${set.regression.dropped.length}${names(set.regression.dropped)}; not fully scored ${set.regression.incomplete.length}${names(set.regression.incomplete)}`,
  );
  console.log(
    `capability set ${set.capability.ids.length}; not fully scored ${set.capability.incomplete.length}`,
  );
  console.log(`  ${pairedLine("passed repeats", set.capability.passes)}`);
  console.log(`  ${pairedLine("steps right", set.capability.stepsPassed)}`);
  if (set.baselineIncomplete.length)
    console.log(
      `baseline runs not fully scored or with unequal repeats: ${set.baselineIncomplete.length}${names(set.baselineIncomplete)} (the A/A gap can't be trusted)`,
    );
  console.log(
    set.meetsSplit ? "Split met on this set." : "Split NOT met on this set.",
  );
}

console.log("\n## Split bar (B7), dev");
splitSummary(split.dev, true);
if (split.holdout) {
  console.log("\n## Split bar (B7), held-out (counts only)");
  splitSummary(split.holdout, false);
}
if (split.aaProblem)
  console.log(`\nThe A/A run is not the control again: ${split.aaProblem}.`);
console.log(
  `\nEvery journey scored and cost by price (from the bar above): ${split.completeAndCost ? "yes" : "no"}`,
);
console.log(
  split.meetsBar ? "Split bar met on both sets." : "Split bar NOT met.",
);
