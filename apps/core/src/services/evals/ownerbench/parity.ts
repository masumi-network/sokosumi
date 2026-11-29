/**
 * Runtime parity for the owner benchmark. `evals:local` runs journeys on the
 * in-process runtime; deployments run the sandbox runtime, with its own loop,
 * sandbox tools and final report call. A journey whose outcome differs between
 * the two measures the runtime, not the bot, so a version's delta on it is
 * not trusted until two different runtimes agree on it.
 */

/** The slice of one run's report this reads (`sokosumi evals show RUN_ID --json`). */
/** A run's label when the run itself was found invalid (e.g. a refused external call). */
export const INVALID_RUN_PREFIX = "INVALID:";

/**
 * Why a stored run must not be compared or re-judged, or null. A run that
 * never completed, or one marked invalid (an outbound call the eval world
 * refused), measured something other than the bot.
 */
export function invalidRunReason(report: ParityReport): string | null {
  const run = report.run;
  if (!run) return null;
  if (run.label?.startsWith(INVALID_RUN_PREFIX)) return run.label;
  if (run.status && run.status !== "COMPLETED")
    return `run status ${run.status}`;
  return null;
}

export interface ParityResult {
  status: string;
  turnId?: string | null;
  judge?: unknown;
  judgeModel?: string | null;
  output?: unknown;
}

export interface ParityReport {
  /** The run (getEvalRunReport); older reports may lack fields. */
  run?: {
    environment?: string | null;
    status?: string | null;
    label?: string | null;
    commitSha?: string | null;
    models?: unknown;
  };
  cases: {
    caseId: string;
    results: ParityResult[];
  }[];
}

/**
 * True only when a scored row carries zero judge verdicts/votes/models and
 * explicitly proves no bot turns ran (so no judge was invoked). Earlier rejudge
 * exports stamped `judgeMode: "per-item"` even on zero-turn rows, so a bare
 * `judgeMode` marker alone does not disqualify an otherwise proven zero-turn
 * deterministic row. Missing turn proof fails closed.
 */
export function isProvenDeterministicOnly(result: ParityResult): boolean {
  if (result.judge != null) return false;
  if (typeof result.judgeModel === "string" && result.judgeModel.trim() !== "")
    return false;
  if (typeof result.turnId === "string" && result.turnId.trim() !== "")
    return false;
  const output =
    result.output &&
    typeof result.output === "object" &&
    !Array.isArray(result.output)
      ? (result.output as {
          judgeItems?: unknown;
          totals?: { turns?: unknown; tokenTurns?: unknown };
          steps?: { turnIds?: unknown }[];
        })
      : null;
  if (!output) return false;
  if (output.judgeItems != null) return false;
  if (typeof output.totals?.turns === "number" && output.totals.turns > 0)
    return false;
  if (
    typeof output.totals?.tokenTurns === "number" &&
    output.totals.tokenTurns > 0
  )
    return false;
  if (
    Array.isArray(output.steps) &&
    output.steps.some(
      (step) => Array.isArray(step?.turnIds) && step.turnIds.length > 0,
    )
  )
    return false;
  if (output.totals?.turns === 0) return true;
  if (
    Array.isArray(output.steps) &&
    output.steps.length > 0 &&
    output.steps.every(
      (step) => Array.isArray(step?.turnIds) && step.turnIds.length === 0,
    )
  )
    return true;
  return false;
}

function judgeSummary(report: ParityReport): {
  modes: Set<"holistic" | "per-item">;
  models: Set<string>;
  missingModel: number;
} {
  const modes = new Set<"holistic" | "per-item">();
  const models = new Set<string>();
  let missingModel = 0;
  for (const evalCase of report.cases) {
    if (!evalCase.caseId.startsWith("owner-")) continue;
    for (const result of evalCase.results) {
      if (result.status !== "PASSED" && result.status !== "FAILED") continue;
      if (isProvenDeterministicOnly(result)) continue;
      const rawMode = (result.output as { judgeMode?: unknown } | null)
        ?.judgeMode;
      modes.add(rawMode === "per-item" ? "per-item" : "holistic");
      const rawModel =
        typeof result.judgeModel === "string" ? result.judgeModel.trim() : "";
      if (!rawModel) missingModel += 1;
      else models.add(rawModel);
    }
  }
  return { modes, models, missingModel };
}

/**
 * Why two owner-benchmark reports cannot be compared on judge identity, or null.
 * Every judged row must record a non-empty judgeModel, and both reports must
 * use the same single judge mode and single judge model. Rows proven to use
 * only deterministic checks (zero turns, no judge) stay comparable.
 */
export function judgeIdentityMismatch(
  a: ParityReport,
  b: ParityReport,
): string | null {
  const before = judgeSummary(a);
  const after = judgeSummary(b);
  if (before.modes.size > 1 || after.modes.size > 1)
    return "a report mixes holistic and per-item judge results; score every journey under one judge";
  const beforeMode = before.modes.values().next().value;
  const afterMode = after.modes.values().next().value;
  if (beforeMode && afterMode && beforeMode !== afterMode)
    return `the runs used different judges (${beforeMode} vs ${afterMode}); re-score both under the same judge`;
  if (before.missingModel > 0 || after.missingModel > 0)
    return "a scored journey is missing judgeModel; record a non-empty judgeModel on every judged result before comparing";
  if (before.models.size > 1 || after.models.size > 1)
    return `a report mixes judge models (${[...new Set([...before.models, ...after.models])].join(", ")}); score every journey under one judge model`;
  const beforeModel = before.models.values().next().value;
  const afterModel = after.models.values().next().value;
  if (beforeModel && afterModel && beforeModel !== afterModel)
    return `the runs used different judge models (${beforeModel} vs ${afterModel}); re-score both under the same judge model`;
  return null;
}

interface Side {
  /** `adapter/models` of the scored repeats; null when a result lacks it. */
  runtime: string | null;
  /** Per scored repeat: status and the 1-based steps that failed. */
  repeats: { status: string; failedSteps: number[] }[];
}

export interface ParityRow {
  caseId: string;
  a: Side;
  b: Side;
  verdict: "agree" | "divergent" | "unverified";
  reason: string;
}

const SCORED = new Set(["PASSED", "FAILED"]);

function side(results: readonly { status: string; output?: unknown }[]): Side {
  const scored = results.filter((result) => SCORED.has(result.status));
  const runtimes = new Set(
    scored.map((result) => {
      const runtime = (
        result.output as {
          runtime?: { adapter?: string; models?: string };
        } | null
      )?.runtime;
      return runtime?.adapter ? `${runtime.adapter}/${runtime.models}` : null;
    }),
  );
  return {
    runtime: runtimes.size === 1 ? ([...runtimes][0] ?? null) : null,
    repeats: scored.map((result) => {
      const steps =
        (
          result.output as {
            steps?: { index: number; passed?: boolean }[];
          } | null
        )?.steps ?? [];
      return {
        status: result.status,
        failedSteps: steps
          .filter((step) => !step.passed)
          .map((step) => step.index + 1),
      };
    }),
  };
}

const adapterOf = (runtime: string) => runtime.split("/")[0];

/** The repeats' outcomes, order ignored: `PASSED` or `FAILED at 2,3`. */
function outcomes(value: Side): string[] {
  return value.repeats
    .map((repeat) =>
      repeat.status === "PASSED"
        ? "PASSED"
        : `FAILED at ${repeat.failedSteps.join(",") || "?"}`,
    )
    .sort();
}

function compare(a: Side, b: Side): Pick<ParityRow, "verdict" | "reason"> {
  if (a.repeats.length === 0 || b.repeats.length === 0)
    return { verdict: "unverified", reason: "no scored result on one side" };
  if (!a.runtime || !b.runtime)
    return { verdict: "unverified", reason: "runtime not recorded" };
  if (adapterOf(a.runtime) === adapterOf(b.runtime))
    return {
      verdict: "unverified",
      reason: `both ran on ${adapterOf(a.runtime)}`,
    };
  const left = outcomes(a);
  const right = outcomes(b);
  return left.join("|") === right.join("|")
    ? { verdict: "agree", reason: left.join("; ") }
    : {
        verdict: "divergent",
        reason: `${a.runtime}: ${left.join("; ")} vs ${b.runtime}: ${right.join("; ")}`,
      };
}

/** The owner journeys of two runs side by side: agree, divergent or unverified. */
export function journeyParity(a: ParityReport, b: ParityReport): ParityRow[] {
  const judgeProblem = judgeIdentityMismatch(a, b);
  const byCase = (report: ParityReport) =>
    new Map(
      report.cases.map((evalCase) => [evalCase.caseId, evalCase.results]),
    );
  const left = byCase(a);
  const right = byCase(b);
  const ids = [...new Set([...left.keys(), ...right.keys()])].filter((id) =>
    id.startsWith("owner-"),
  );
  return ids.map((caseId) => {
    const sideA = side(left.get(caseId) ?? []);
    const sideB = side(right.get(caseId) ?? []);
    if (judgeProblem !== null) {
      return {
        caseId,
        a: sideA,
        b: sideB,
        verdict: "unverified",
        reason: judgeProblem,
      };
    }
    return { caseId, a: sideA, b: sideB, ...compare(sideA, sideB) };
  });
}
