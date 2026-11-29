/**
 * What `evals:local` prints when a run finishes. Every case gets a line,
 * except the held-out journeys: their ids, errors and progress would show
 * the set, so stdout gets their counts only. Per-case detail stays in the
 * evaluator's `--json-out` file.
 */
import {
  firstCauseErrorFromOutput,
  firstCauseFromOutput,
  formatFirstCauseCounts,
  summarizeFirstCauses,
} from "./first-cause";
import { HOLDOUT_PREFIX } from "./holdout";

export interface RunResultRow {
  caseId: string;
  repeat: number;
  status: string;
  durationMs: number | null;
  error: string | null;
  output: unknown;
}

function progress(output: unknown): string {
  const { score, totals } = (output ?? {}) as {
    score?: { stepsPassed: number; stepsTotal: number; reached: number };
    totals?: { toolErrors: number; retries: number; costUsd: number };
  };
  return score && totals
    ? `steps ${score.stepsPassed}/${score.stepsTotal}, first ${score.reached} in a row, ${totals.toolErrors} tool errors, ${totals.retries} retries, $${totals.costUsd.toFixed(2)}`
    : "";
}

function firstCauseColumn(output: unknown): string {
  const fc = firstCauseFromOutput(output);
  if (fc) {
    const detail = [
      fc.stepIndex != null ? `s${fc.stepIndex}` : null,
      fc.toolCall,
    ]
      .filter(Boolean)
      .join(" ");
    return detail ? `cause:${fc.cause} (${detail})` : `cause:${fc.cause}`;
  }
  if (firstCauseErrorFromOutput(output)) return "cause:error";
  return "";
}

export function runOutputLines(results: readonly RunResultRow[]): string[] {
  const hasAnyDevFirstCause = results.some(
    (result) =>
      !result.caseId.startsWith(HOLDOUT_PREFIX) &&
      (firstCauseFromOutput(result.output) !== null ||
        firstCauseErrorFromOutput(result.output) !== null),
  );
  const held = results.filter((result) =>
    result.caseId.startsWith(HOLDOUT_PREFIX),
  );
  const lines = results
    .filter((result) => !result.caseId.startsWith(HOLDOUT_PREFIX))
    .map((result) => {
      const cols = [
        result.caseId,
        `r${result.repeat}`,
        result.status,
        result.durationMs == null
          ? ""
          : `${Math.round(result.durationMs / 1000)}s`,
        progress(result.output),
        result.error?.slice(0, 160) ?? "",
      ];
      if (hasAnyDevFirstCause) cols.push(firstCauseColumn(result.output));
      return cols.join("\t");
    });
  if (!held.length) return lines;
  const count = (status: string) =>
    held.filter((result) => result.status === status).length;
  const unscored = held.length - count("PASSED") - count("FAILED");
  const journeys = new Set(held.map((result) => result.caseId)).size;
  const heldSummary = summarizeFirstCauses(held);
  const heldCauses = formatFirstCauseCounts(heldSummary.holdout);
  const heldCauseParts: string[] = [];
  if (heldCauses) heldCauseParts.push(heldCauses);
  if (heldSummary.holdoutErrored > 0) {
    heldCauseParts.push(
      `${heldSummary.holdoutErrored} failed to classify (incomplete)`,
    );
  }
  const causeSuffix = heldCauseParts.length
    ? ` First causes (triage only): ${heldCauseParts.join("; ")}.`
    : "";
  return [
    ...lines,
    `Held-out set: ${journeys} journeys, ${held.length} repeats: ${count("PASSED")} passed, ${count("FAILED")} failed, ${unscored} did not score (${unscored ? "incomplete" : "complete"}).${causeSuffix} Per-case results are only in the --json-out file.`,
  ];
}
