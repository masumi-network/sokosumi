import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CoreHttpClient } from "../../api/http-client.js";
import {
  type CommandContext,
  type CommandOptions,
  option,
  optionString,
  writeJson,
  writeText,
} from "./command-helpers.js";

/**
 * Eval runs from the terminal, for development: start a run, wait for it,
 * read what got better or worse. Platform admins only; Core refuses others.
 *
 *   sokosumi evals run --suite cmo --repeats 1 --wait
 *   sokosumi evals run --cases ambiguous-request,chat-post --wait --tick
 *   sokosumi evals show RUN_ID --markdown
 *   sokosumi evals show RUN_ID --summary-md --slug cmo-v8
 */
interface EvalsCommandContext extends CommandContext {
  subcommand?: string;
  positionalId?: string;
  options?: CommandOptions;
  /** Waits between polls; tests pass a stub. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const EVALS_COMMANDS = ["run", "show", "list", "cases"] as const;
const POLL_MS = 20_000;
const WAIT_LIMIT_MS = 6 * 60 * 60_000;
const OUTCOME_ORDER = [
  "regressed",
  "error",
  "failing",
  "flaky",
  "fixed",
  "passing",
  "pending",
  "skipped",
] as const;

interface EvalRun {
  id: string;
  createdAt: string;
  trigger: string;
  status: string;
  suites: string[];
  repeats: number;
  commitSha: string | null;
  commitMessage?: string | null;
  prNumber: number | null;
  environment: string;
  models: Record<string, string | null>;
}

interface EvalCaseReport {
  caseId: string;
  suite: string;
  area: string;
  title: string;
  outcome: (typeof OUTCOME_ORDER)[number];
  states: string[];
  passRate: number | null;
  baselinePassRate: number | null;
  costUsd: number | null;
  usualCostUsd: number | null;
  costlier: boolean;
  durationMs: number | null;
  usualDurationMs: number | null;
  slower: boolean;
  results: {
    repeat: number;
    status: string;
    error: string | null;
    checks: { label: string; pass: boolean; actual: string }[];
    judge: { verdict?: string; rationale?: string; issues?: string[] } | null;
    judgeModel?: string | null;
  }[];
}

interface EvalRunReport {
  run: EvalRun;
  baseline: { id: string; createdAt: string; prNumber: number | null } | null;
  summary: {
    counts: Record<string, number>;
    costlier: number;
    slower: number;
    /** Every case counts once, whatever its repeats. */
    passRate: number | null;
    passed: number;
    scored: number;
    open: number;
    costUsd: number;
  };
  cases: EvalCaseReport[];
}

function data<T>(response: unknown): T {
  if (!response || typeof response !== "object" || !("data" in response))
    throw new Error("Invalid evals response: missing data");
  return (response as { data: T }).data;
}

function percent(rate: number | null): string {
  return rate === null ? "–" : `${Math.round(rate * 100)}%`;
}

function runRef(run: Pick<EvalRun, "prNumber" | "commitSha">): string {
  if (run.prNumber) return `#${run.prNumber}`;
  return run.commitSha ? run.commitSha.slice(0, 7) : "no commit";
}

/** Why a case did not pass, in one line: a failed check, the judge, or the error. */
function caseReason(evalCase: EvalCaseReport): string {
  for (const result of evalCase.results) {
    const check = result.checks.find((item) => !item.pass);
    if (check) return `${check.label}: ${check.actual}`.slice(0, 200);
  }
  for (const result of evalCase.results)
    if (result.judge?.verdict === "fail" && result.judge.issues?.[0])
      return `judge: ${result.judge.issues[0]}`.slice(0, 200);
  return (evalCase.results.find((result) => result.error)?.error ?? "").slice(
    0,
    200,
  );
}

function needsALook(evalCase: EvalCaseReport): boolean {
  return !["passing", "pending", "skipped"].includes(evalCase.outcome);
}

function money(usd: number | null): string {
  return usd === null ? "–" : `$${usd.toFixed(2)}`;
}

function minutes(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 60_000).toFixed(1)} min`;
}

/** Cases that cost or took more than 1.3 times their usual weekly run. */
function usageLines(report: EvalRunReport): string[] {
  return report.cases.flatMap((evalCase) => [
    ...(evalCase.costlier
      ? [
          `- Costlier \`${evalCase.caseId}\`: ${money(evalCase.costUsd)}, usually ${money(evalCase.usualCostUsd)}`,
        ]
      : []),
    ...(evalCase.slower
      ? [
          `- Slower \`${evalCase.caseId}\`: ${minutes(evalCase.durationMs)}, usually ${minutes(evalCase.usualDurationMs)}`,
        ]
      : []),
  ]);
}

function sorted(cases: EvalCaseReport[]): EvalCaseReport[] {
  return [...cases].sort(
    (a, b) =>
      OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome),
  );
}

function counts(report: EvalRunReport): string {
  return OUTCOME_ORDER.filter((outcome) => report.summary.counts[outcome])
    .map((outcome) => `${report.summary.counts[outcome]} ${outcome}`)
    .join(" · ");
}

function formatReportText(report: EvalRunReport): string[] {
  const { run, summary } = report;
  return [
    `Eval run ${run.id} · ${run.trigger.toLowerCase()} · ${run.environment} · ${runRef(run)} · ${run.status.toLowerCase()}`,
    `${percent(summary.passRate)} passed (${summary.passed} of ${summary.scored} repeats)${summary.open ? `, ${summary.open} to go` : ""} · $${summary.costUsd.toFixed(2)}`,
    report.baseline
      ? `Compared with the weekly run of ${report.baseline.createdAt} (${runRef({ prNumber: report.baseline.prNumber, commitSha: null })})`
      : "No weekly run before this one to compare with.",
    counts(report),
    ...sorted(report.cases)
      .filter(needsALook)
      .map(
        (evalCase) =>
          `${evalCase.outcome.toUpperCase().padEnd(9)} ${evalCase.caseId} ${percent(evalCase.passRate)} (was ${percent(evalCase.baselinePassRate)})  ${caseReason(evalCase)}`,
      ),
    ...usageLines(report).map((line) => line.slice(2)),
  ];
}

/** The table a PR's Evidence section takes. */
function formatReportMarkdown(report: EvalRunReport): string[] {
  const { run, summary } = report;
  const suites = [...new Set(report.cases.map((evalCase) => evalCase.suite))];
  const lines = [
    `**Evals** (${run.environment}, ${runRef(run)}, ${run.repeats} ${run.repeats === 1 ? "repeat" : "repeats"}${report.baseline ? `, vs weekly run ${runRef({ prNumber: report.baseline.prNumber, commitSha: null })}` : ""})`,
    "",
    "| Suite | Passed | Regressed | Fixed | Flaky | Failing |",
    "| --- | --- | --- | --- | --- | --- |",
    ...suites.map((suite) => {
      const cases = report.cases.filter((evalCase) => evalCase.suite === suite);
      const count = (outcome: string) =>
        cases.filter((evalCase) => evalCase.outcome === outcome).length;
      const results = cases.flatMap((evalCase) => evalCase.states);
      const passed = results.filter((state) => state === "PASSED").length;
      const scored = results.filter((state) =>
        ["PASSED", "FAILED", "ERROR"].includes(state),
      ).length;
      return `| ${suite} | ${passed}/${scored} | ${count("regressed")} | ${count("fixed")} | ${count("flaky")} | ${count("failing") + count("error")} |`;
    }),
  ];
  const changed = sorted(report.cases).filter(
    (evalCase) =>
      evalCase.outcome === "regressed" || evalCase.outcome === "fixed",
  );
  if (changed.length)
    lines.push(
      "",
      ...changed.map(
        (evalCase) =>
          `- ${evalCase.outcome === "regressed" ? "▼" : "▲"} \`${evalCase.caseId}\` ${percent(evalCase.baselinePassRate)} → ${percent(evalCase.passRate)}${evalCase.outcome === "regressed" ? `: ${caseReason(evalCase)}` : ""}`,
      ),
    );
  const usage = usageLines(report);
  if (usage.length) lines.push("", ...usage);
  lines.push(
    "",
    `Cost $${summary.costUsd.toFixed(2)} · ${summary.costlier} costlier, ${summary.slower} slower than usual · run \`${run.id}\``,
  );
  return lines;
}

function bots(models: EvalRun["models"]): string {
  const str = (value: string | boolean | null | undefined) =>
    typeof value === "string" ? value : null;
  const bot = (
    name: string,
    version?: string | boolean | null,
    model?: string | boolean | null,
  ) => {
    const versionText = str(version);
    const modelText = str(model);
    return versionText
      ? `${name} ${versionText}${modelText ? ` (${modelText})` : ""}`
      : null;
  };
  return (
    [
      bot("Soko Bot", models.sokoBotVersionId, models.sokoBotModel),
      bot("Cuso", models.cusoVersionId, models.cusoModel),
    ]
      .filter(Boolean)
      .join(", ") || "not recorded"
  );
}

function failedCaseLines(evalCase: EvalCaseReport): string[] {
  const checks = new Set(
    evalCase.results.flatMap((result) =>
      result.checks
        .filter((check) => !check.pass)
        .map((check) => `${check.label}: ${check.actual}`),
    ),
  );
  const judges = new Set(
    evalCase.results.flatMap((result) =>
      result.judge?.verdict && result.judge.verdict !== "pass"
        ? [
            `${result.judge.verdict}, ${result.judge.rationale ?? result.judge.issues?.[0] ?? ""}`,
          ]
        : [],
    ),
  );
  const errors = new Set(
    evalCase.results.flatMap((result) => (result.error ? [result.error] : [])),
  );
  return [
    `### \`${evalCase.caseId}\`: ${evalCase.title}`,
    "",
    ...[...checks].map((check) => `- Failed check: ${check}`),
    ...[...judges].map((judge) => `- Judge: ${judge}`),
    ...[...errors].map((error) => `- Error: ${error}`),
    "",
  ];
}

/** The run as a file for docs/evals/runs; the agent fills in the last sections. */
function formatSummaryMarkdown(report: EvalRunReport, slug: string): string[] {
  const { run } = report;
  const judges = [
    ...new Set(
      report.cases.flatMap((evalCase) =>
        evalCase.results.flatMap((result) =>
          result.judgeModel ? [result.judgeModel] : [],
        ),
      ),
    ),
  ];
  const changed = sorted(report.cases).filter(
    (evalCase) => evalCase.passRate !== evalCase.baselinePassRate,
  );
  const failed = sorted(report.cases).filter((evalCase) =>
    evalCase.states.some((state) => state === "FAILED" || state === "ERROR"),
  );
  const commit = run.commitSha
    ? `\`${run.commitSha.slice(0, 7)}\`${run.commitMessage ? ` ${run.commitMessage}` : ""}`
    : "not recorded";
  return [
    `# Eval run: ${slug}`,
    "",
    `- Date: ${run.createdAt.slice(0, 10)}`,
    `- Run: \`${run.id}\` (${run.trigger.toLowerCase()}, ${run.status.toLowerCase()})`,
    `- Environment: ${run.environment}`,
    `- Commit: ${commit}${run.prNumber ? `, PR #${run.prNumber}` : ""}`,
    `- Bots: ${bots(run.models)}`,
    `- Judge: ${judges.join(", ") || "none recorded"}`,
    `- Repeats: ${run.repeats}`,
    `- Cost: $${report.summary.costUsd.toFixed(2)}`,
    "",
    "## Results",
    "",
    ...formatReportMarkdown(report),
    "",
    "## Before and after",
    "",
    ...(report.baseline
      ? [
          `Baseline: weekly run ${report.baseline.id} of ${report.baseline.createdAt.slice(0, 10)} (${runRef({ prNumber: report.baseline.prNumber, commitSha: null })}).`,
          "",
          ...(changed.length
            ? [
                "| Case | Before | After | Outcome |",
                "| --- | --- | --- | --- |",
                ...changed.map(
                  (evalCase) =>
                    `| \`${evalCase.caseId}\` | ${percent(evalCase.baselinePassRate)} | ${percent(evalCase.passRate)} | ${evalCase.outcome} |`,
                ),
              ]
            : ["Every case passed as often as in the baseline."]),
        ]
      : ["No baseline: no weekly run before this one on this environment."]),
    "",
    "## Failed cases",
    "",
    ...(failed.length ? failed.flatMap(failedCaseLines) : ["None.", ""]),
    "## Why the failures happened",
    "",
    "_To fill in: the cause of each failure, or why it does not matter._",
    "",
    "## Verdict",
    "",
    "_To fill in: ship or don't ship, because …_",
    "",
    "## Links",
    "",
    "_Sheets, screenshots, the PR._",
  ];
}

function currentBranch(): string | null {
  try {
    return (
      execFileSync("git", ["branch", "--show-current"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function summarySlug(report: EvalRunReport, options?: CommandOptions): string {
  const slug =
    optionString(options, "slug") ??
    (report.run.prNumber ? `pr-${report.run.prNumber}` : currentBranch()) ??
    report.run.id.slice(0, 8);
  return slug
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function writeSummary(
  context: EvalsCommandContext,
  report: EvalRunReport,
) {
  const slug = summarySlug(report, context.options);
  const path =
    optionString(context.options, "out") ??
    join("docs/evals/runs", `${report.run.createdAt.slice(0, 10)}-${slug}.md`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${formatSummaryMarkdown(report, slug).join("\n")}\n`);
  writeText(context.stdout, [`Wrote ${path}`]);
}

function validate(context: EvalsCommandContext) {
  const subcommand = EVALS_COMMANDS.find(
    (command) => command === context.subcommand,
  );
  if (!subcommand)
    throw new Error(
      "Usage: sokosumi evals run|show|list|cases [options]. See sokosumi --help.",
    );
  if (subcommand === "show" && !context.positionalId)
    throw new Error(
      "Usage: sokosumi evals show RUN_ID [--markdown | --summary-md [--slug S] [--out PATH]]",
    );
  if (subcommand !== "show" && context.positionalId)
    throw new Error(`Unexpected argument: ${context.positionalId}`);
  return subcommand;
}

function runBody(options: CommandOptions | undefined) {
  const suite = optionString(options, "suite");
  if (suite && !["soko-bot", "cmo", "all"].includes(suite))
    throw new Error("--suite is soko-bot, cmo or all");
  const cases = optionString(options, "cases")
    ?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const repeatsInput = optionString(options, "repeats");
  const repeats = repeatsInput === undefined ? undefined : Number(repeatsInput);
  if (
    repeats !== undefined &&
    (!Number.isInteger(repeats) || repeats < 1 || repeats > 3)
  )
    throw new Error("--repeats is 1, 2 or 3");
  const version = optionString(options, "soko-bot-version");
  const cusoVersion = optionString(options, "cuso-version");
  return {
    ...(suite && suite !== "all" ? { suites: [suite] } : {}),
    ...(cases?.length ? { caseIds: cases } : {}),
    ...(repeats ? { repeats } : {}),
    ...(version ? { sokoBotVersionId: version } : {}),
    ...(cusoVersion ? { cusoVersionId: cusoVersion } : {}),
  };
}

async function waitForRun(
  client: CoreHttpClient,
  runId: string,
  context: EvalsCommandContext,
): Promise<EvalRunReport> {
  const sleep =
    context.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tick = option(context.options, "tick") === true;
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let lastOpen = -1;
  for (;;) {
    if (tick) await client.post("/v1/admin/evals/tick", {}, context.signal);
    const report = data<EvalRunReport>(
      await client.get(`/v1/admin/evals/runs/${runId}`, context.signal),
    );
    if (report.run.status === "COMPLETED" || report.run.status === "CANCELLED")
      return report;
    if (!context.json && report.summary.open !== lastOpen) {
      writeText(context.stdout, [
        `${report.run.status.toLowerCase()}: ${report.summary.open} to go, ${report.summary.passed} of ${report.summary.scored} passed so far`,
      ]);
      lastOpen = report.summary.open;
    }
    if (Date.now() > deadline)
      throw new Error(
        `Run ${runId} is still ${report.run.status} after 6 hours`,
      );
    await sleep(POLL_MS, context.signal);
  }
}

async function writeReport(
  context: EvalsCommandContext,
  report: EvalRunReport,
) {
  if (option(context.options, "summary-md") === true)
    await writeSummary(context, report);
  else if (context.json) writeJson(context.stdout, report);
  else if (option(context.options, "markdown") === true)
    writeText(context.stdout, formatReportMarkdown(report));
  else writeText(context.stdout, formatReportText(report));
}

export async function runEvalsCommand(
  context: EvalsCommandContext,
): Promise<void> {
  const subcommand = validate(context);
  const { client, stdout, json = false } = context;
  if (subcommand === "cases") {
    const cases = data<
      {
        id: string;
        suite: string;
        area: string;
        title: string;
        requires: string | null;
      }[]
    >(await client.get("/v1/admin/evals/cases", context.signal));
    if (json) writeJson(stdout, cases);
    else
      writeText(
        stdout,
        cases.map(
          (evalCase) =>
            `${evalCase.suite.padEnd(8)} ${evalCase.area.padEnd(18)} ${evalCase.id}${evalCase.requires ? ` (needs ${evalCase.requires})` : ""}`,
        ),
      );
    return;
  }
  if (subcommand === "list") {
    const limit = optionString(context.options, "limit") ?? "20";
    const runs = data<
      (EvalRun & {
        scores: Record<
          string,
          { passed: number; scored: number; open: number }
        >;
        costUsd: number;
      })[]
    >(
      await client.get(
        `/v1/admin/evals/runs?limit=${encodeURIComponent(limit)}`,
        context.signal,
      ),
    );
    if (json) writeJson(stdout, runs);
    else
      writeText(
        stdout,
        runs.map(
          (run) =>
            `${run.createdAt} ${run.trigger.toLowerCase().padEnd(6)} ${run.status.toLowerCase().padEnd(9)} ${runRef(run).padEnd(9)} ${Object.entries(
              run.scores,
            )
              .map(
                ([suite, score]) =>
                  `${suite} ${score.passed}/${score.scored}${score.open ? ` (+${score.open})` : ""}`,
              )
              .join("  ")}  $${run.costUsd.toFixed(2)}  ${run.id}`,
        ),
      );
    return;
  }
  if (subcommand === "show") {
    const report = data<EvalRunReport>(
      await client.get(
        `/v1/admin/evals/runs/${encodeURIComponent(context.positionalId ?? "")}`,
        context.signal,
      ),
    );
    await writeReport(context, report);
    return;
  }
  const run = data<EvalRun>(
    await client.post(
      "/v1/admin/evals/runs",
      runBody(context.options),
      context.signal,
    ),
  );
  if (option(context.options, "wait") !== true) {
    if (json) writeJson(stdout, run);
    else
      writeText(stdout, [
        `Started eval run ${run.id} (${run.status.toLowerCase()}), ${run.repeats} ${run.repeats === 1 ? "repeat" : "repeats"}.`,
        `Follow it with sokosumi evals show ${run.id}, or add --wait.`,
      ]);
    return;
  }
  if (!json) writeText(stdout, [`Started eval run ${run.id}. Waiting for it…`]);
  await writeReport(context, await waitForRun(client, run.id, context));
}
