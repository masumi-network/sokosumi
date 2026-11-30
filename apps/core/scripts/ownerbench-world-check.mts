/**
 * Benchmark world validation (B2, research2 R3-A): runs each owner journey
 * through the real runner and Core with no model, and checks the world and
 * the grader, not the bot.
 *
 *   1. A do-nothing agent ("OK", no tools) must FAIL the journey.
 *   2. The journey's reference script must PASS every check.
 *   3. Each journey runs twice in a row: every pass must give the same
 *      checks, and right after the runner's reset the lane must hold nothing
 *      from earlier work.
 *
 * Nothing asks a model: the agent and Jev answer from a script, the judge is
 * off, and every provider key is a dummy, so any other call fails loudly.
 * Held-out journeys print as counts only; per-case detail goes to --json-out.
 * Exits 1 when any journey fails a check, a run is invalid or a reference
 * script is missing.
 *
 *   pnpm --filter @sokosumi/core ownerbench:world-check --suite soko-bot
 *   pnpm --filter @sokosumi/core ownerbench:world-check --cases owner-pdf-to-x-posts --modes reference --passes 1
 */
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    suite: { type: "string", multiple: true },
    cases: { type: "string" },
    modes: { type: "string", default: "noop,reference" },
    passes: { type: "string", default: "2" },
    holdout: { type: "string" },
    "json-out": { type: "string" },
    /** A private module whose default export, given SCRIPT_HELPERS, returns held-out scripts. */
    scripts: { type: "string" },
    /**
     * B8: each run has 3 repeats, one per wording of the owner steps (their
     * own words and the two frozen variants), so every check must hold on
     * every wording.
     */
    "wording-variants": { type: "boolean", default: false },
  },
});

type Mode = "noop" | "reference";
const MODES: readonly Mode[] = ["noop", "reference"];

/** An invocation that could reach a provider or a shared database never starts. */
function admissionProblem(): string | null {
  const modes = values.modes.split(",");
  const bad = modes.filter((mode) => !MODES.includes(mode as Mode));
  if (bad.length)
    return `Unknown mode(s): ${bad.join(", ")}; use noop,reference`;
  if (!(Number(values.passes) >= 1)) return "--passes must be 1 or more";
  if (process.env.VERCEL || process.env.NODE_ENV === "production")
    return "A world check runs locally only (VERCEL or NODE_ENV=production is set)";
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"]) {
    const url = process.env[key];
    if (!url) return `${key} must point at a local database`;
    const host = new URL(url).hostname;
    if (!["localhost", "127.0.0.1", "::1"].includes(host))
      return `${key} points at ${host}; a world check runs on a local database only`;
  }
  return null;
}
const refused = admissionProblem();
if (refused) {
  console.error(refused);
  process.exit(2);
}

if (values.holdout) process.env.OWNERBENCH_HOLDOUT_FILE = values.holdout;
process.env.SOKO_BOT_RUNTIME_ADAPTER = "in-process";
// Live chat updates land in a local stand-in, never the real Ably app.
process.env.EVAL_ABLY_STAND_IN = "1";
process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN = "";
// No remote eval Blob store: every file read/write lands in the on-disk stand-in.
delete process.env.EVAL_BLOB_STORE_ID;
// No model, media, search, mail, payment or remote storage provider is
// reachable: a call to one fails loudly instead of spending or sending.
// Blob tokens stay truthy dummy values so Core routes file operations into
// the `@vercel/blob` on-disk stand-in installed below without ever seeing a
// real store token.
for (const key of [
  "AI_GATEWAY_API_KEY",
  "SOKO_BOT_AI_GATEWAY_API_KEY",
  "CMO_AI_GATEWAY_API_KEY",
  "PROJECT_MEMORY_AI_GATEWAY_API_KEY",
  "EVALS_AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "FAL_KEY",
  "EXA_API_KEY",
  "COMPOSIO_API_KEY",
  "ZERNIO_API_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "BLOB_READ_WRITE_TOKEN",
  "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN",
  "DATA_ROOM_BLOB_READ_WRITE_TOKEN",
])
  process.env[key] = "world-check-off";
for (const key of ["OPENROUTER_DEFAULT_API_KEY", "OPENROUTER_CHAT_API_KEY"])
  process.env[key] = "sk-or-world-check-off";

// Before any Core module, so `@vercel/blob` resolves to the on-disk stand-in
// and no client keeps an unguarded fetch: every request off this machine is
// refused and counted, the plan, Gateway and remote Blob hosts included,
// since a world check asks no model and touches no remote storage. A caught
// refusal still counts, so the verdict fails on it.
const configuredBlobDir = process.env.EVAL_LOCAL_BLOB_DIR?.trim() || null;
const localBlobDir =
  configuredBlobDir ??
  (await mkdtemp(join(tmpdir(), "ownerbench-world-check-blob-")));
if (!configuredBlobDir) {
  process.on("exit", () => {
    rmSync(localBlobDir, { recursive: true, force: true });
  });
}
const { installLocalBlob } = await import("@/lib/evals/install-local-blob");
installLocalBlob(localBlobDir);

const { installEvalOutboundGuard, outboundAttempts } = await import(
  "@/lib/evals/outbound-guard"
);
installEvalOutboundGuard("enforce", process.env.EVAL_OUTBOUND_LOG, {
  modelHosts: false,
});

const { default: prisma } = await import("@/lib/db/prisma");
const { createEvalRun, tickEvalRuns } = await import(
  "@/services/evals/eval-runs.service"
);
const { EVAL_CASES } = await import("@/services/evals/eval-cases");
const {
  auditBeforeFirstStep,
  setMessageAliases,
  setReferenceScript,
  takeScriptErrors,
  worldCheckMode,
} = await import("@/lib/evals/world-check");
const { REFERENCE_SCRIPTS, SCRIPT_HELPERS } = await import(
  "@/lib/evals/reference-scripts"
);
if (values.scripts) {
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const privateScripts = await import(
    pathToFileURL(resolve(values.scripts)).href
  );
  Object.assign(REFERENCE_SCRIPTS, privateScripts.default(SCRIPT_HELPERS));
}
const { journeyProblems, resultInvalid } = await import(
  "@/lib/evals/world-check-verdict"
);
type WorldCheckCheck =
  import("@/lib/evals/world-check-verdict").WorldCheckCheck;
type WorldCheckRun = import("@/lib/evals/world-check-verdict").WorldCheckRun;
type ResultRun = import("@/lib/evals/world-check-verdict").WorldCheckResult;
const { HOLDOUT_PREFIX } = await import("@/services/evals/ownerbench/holdout");
const { OWNER_STEP_VARIANTS } = await import(
  "@/services/evals/ownerbench/journey-variants"
);
const { OWNER_JOURNEYS } = await import("@/services/evals/ownerbench/journeys");
const wordingVariants = values["wording-variants"];

/** Each variant of the journey's owner steps, with the step's own words. */
function variantAliases(caseId: string): [string, string][] {
  const steps = OWNER_JOURNEYS.find((journey) => journey.id === caseId)?.steps;
  return Object.entries(OWNER_STEP_VARIANTS[caseId] ?? {}).flatMap(
    ([index, variants]) => {
      const step = steps?.[Number(index)];
      return step?.kind === "owner"
        ? variants.map((variant): [string, string] => [variant, step.message])
        : [];
    },
  );
}

const modes = values.modes.split(",") as Mode[];
const suites = values.suite as ("soko-bot" | "cmo")[] | undefined;
const named = values.cases?.split(",").map((id) => id.trim());
const journeys = EVAL_CASES.filter(
  (evalCase) =>
    evalCase.kind === "journey" &&
    (!suites || suites.includes(evalCase.suite)) &&
    (!named || named.includes(evalCase.id)),
);
const unknown = (named ?? []).filter(
  (id) => !journeys.some((journey) => journey.id === id),
);
if (unknown.length) {
  console.error(`Not an owner journey: ${unknown.join(", ")}`);
  process.exit(2);
}
// An empty selection would validate nothing and still exit 0.
if (!journeys.length) {
  console.error(
    `No owner journey matches --suite ${(suites ?? []).join(",") || "(all)"}${named ? ` --cases ${named.join(",")}` : ""}; use soko-bot or cmo.`,
  );
  process.exit(2);
}

if (
  (await prisma.evalRun.count({
    where: { status: { in: ["QUEUED", "RUNNING"] } },
  })) > 0
) {
  console.error(
    "An eval run is already queued or running on this database; point DATABASE_URL at your own.",
  );
  process.exit(2);
}

type Check = WorldCheckCheck;
interface CaseRun extends WorldCheckRun {
  /** Work each repeat left unfinished when it ended, by repeat (the next reset clears it). */
  atEnd: Record<number, Record<string, number>>;
}

const OPEN_TURNS = [
  "QUEUED",
  "STARTING",
  "RUNNING",
  "CANCEL_REQUESTED",
] as const;
const OPEN_IMAGE_JOBS = ["PENDING", "SUBMITTING", "QUEUED", "RUNNING"] as const;
const OPEN_POSTS = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
  "PUBLISHING",
] as const;

/** Earlier work on the lane's workspace: open things, and work made before the journey began. */
async function laneState(
  workspaceId: string,
  before: Date,
  exceptTurnId?: string,
): Promise<Record<string, number>> {
  const [turns, watches, imageJobs, posts, tables] = await Promise.all([
    prisma.sokoBotTurn.count({
      where: {
        workspaceId,
        status: { in: [...OPEN_TURNS] },
        ...(exceptTurnId ? { id: { not: exceptTurnId } } : {}),
      },
    }),
    prisma.sokoBotWatch.count({
      where: { status: "WAITING", sokoBot: { workspaceId } },
    }),
    prisma.projectImageJob.count({
      where: { workspaceId, status: { in: [...OPEN_IMAGE_JOBS] } },
    }),
    prisma.socialPost.count({
      where: {
        project: { workspaceId },
        createdAt: { lt: before },
        status: { in: [...OPEN_POSTS] },
      },
    }),
    prisma.dataTable.count({
      where: { workspaceId, createdAt: { lt: before } },
    }),
  ]);
  return {
    openTurns: turns,
    waitingWatches: watches,
    openImageJobs: imageJobs,
    earlierOpenPosts: posts,
    earlierTables: tables,
  };
}

async function runOnce(
  caseId: string,
  mode: Mode,
  pass: number,
): Promise<CaseRun> {
  process.env.OWNERBENCH_WORLD_CHECK = mode;
  if (worldCheckMode() !== mode)
    throw new Error(`The scripted runtime did not switch on (${mode})`);
  setReferenceScript(
    mode === "reference"
      ? (REFERENCE_SCRIPTS[caseId] ?? { turns: [] })
      : { turns: [] },
  );
  setMessageAliases(wordingVariants ? variantAliases(caseId) : []);
  takeScriptErrors();
  // Each repeat runs in its own lane: the first turn seen in a lane's
  // workspace is its first step, right after that lane's reset.
  const afterReset = new Map<string, Promise<Record<string, number>>>();
  const journeyStart = new Date();
  auditBeforeFirstStep(async (turnId) => {
    const { workspaceId } = await prisma.sokoBotTurn.findUniqueOrThrow({
      where: { id: turnId },
      select: { workspaceId: true },
    });
    if (!afterReset.has(workspaceId))
      afterReset.set(workspaceId, laneState(workspaceId, journeyStart, turnId));
    await afterReset.get(workspaceId);
  });
  const run = await createEvalRun({
    trigger: "MANUAL",
    caseIds: [caseId],
    repeats: wordingVariants ? 3 : 1,
    wordingVariants,
    label: `world check, ${mode}, pass ${pass}`,
  });
  for (;;) {
    const tick = await tickEvalRuns();
    const { status } = await prisma.evalRun.findUniqueOrThrow({
      where: { id: run.id },
      select: { status: true },
    });
    if (tick.completed || (status !== "QUEUED" && status !== "RUNNING")) break;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  auditBeforeFirstStep(null);
  const rows = await prisma.evalResult.findMany({
    where: { runId: run.id },
    orderBy: { repeat: "asc" },
    select: {
      repeat: true,
      status: true,
      error: true,
      checks: true,
      finishedAt: true,
      turnId: true,
    },
  });
  const laneOf = new Map(
    (
      await prisma.sokoBotTurn.findMany({
        where: {
          id: { in: rows.flatMap((row) => (row.turnId ? [row.turnId] : [])) },
        },
        select: { id: true, workspaceId: true },
      })
    ).map((turn) => [turn.id, turn.workspaceId]),
  );
  // A script step that threw, or a scripted call the SDK refused, makes the
  // run say nothing about the world.
  const scriptErrors = takeScriptErrors();
  const atEnd: CaseRun["atEnd"] = {};
  const results: ResultRun[] = [];
  for (const row of rows) {
    const checks = (row.checks ?? []) as unknown as Check[];
    const workspaceId = row.turnId ? laneOf.get(row.turnId) : undefined;
    const observed = workspaceId ? afterReset.get(workspaceId) : undefined;
    if (workspaceId)
      atEnd[row.repeat] = await laneState(workspaceId, new Date(0));
    results.push({
      repeat: row.repeat,
      checks,
      invalid: scriptErrors.length
        ? `script error: ${scriptErrors.join("; ").slice(0, 300)}`
        : resultInvalid({ ...row, checks }),
      afterReset: observed ? await observed : null,
    });
  }
  return { mode, pass, results, atEnd };
}

interface Verdict {
  caseId: string;
  heldOut: boolean;
  problems: string[];
  runs: CaseRun[];
}

const verdicts: Verdict[] = [];
for (const evalCase of journeys) {
  const runs: CaseRun[] = [];
  const attemptsBefore = outboundAttempts().length;
  for (let pass = 1; pass <= Number(values.passes); pass += 1)
    for (const mode of modes) runs.push(await runOnce(evalCase.id, mode, pass));
  const problems = journeyProblems(runs, {
    modes,
    hasScript: Boolean(REFERENCE_SCRIPTS[evalCase.id]),
  });
  const attempted = outboundAttempts().slice(attemptsBefore);
  if (attempted.length)
    problems.push(
      `OUTBOUND: ${attempted.length} refused call(s) off this machine (${[...new Set(attempted.map((attempt) => attempt.host))].join(", ")})`,
    );
  verdicts.push({
    caseId: evalCase.id,
    heldOut: evalCase.id.startsWith(HOLDOUT_PREFIX),
    problems,
    runs,
  });
}

for (const verdict of verdicts.filter((each) => !each.heldOut))
  console.log(
    `${verdict.caseId}: ${verdict.problems.length ? verdict.problems.join(" | ") : "ok"}`,
  );
const held = verdicts.filter((verdict) => verdict.heldOut);
if (held.length) {
  const count = (pattern: RegExp) =>
    held.filter((verdict) =>
      verdict.problems.some((problem) => pattern.test(problem)),
    ).length;
  console.log(
    `held-out: ${held.length} journeys; invalid runs ${count(/INVALID RUN/)}, do-nothing passes ${count(/do-nothing PASSES/)}, reference fails ${count(/reference FAILS/)}, uncovered ${count(/UNCOVERED/)}, passes differ ${count(/passes give different/)}, leftovers ${count(/left over|not checked/)}, outbound ${count(/OUTBOUND/)}`,
  );
}
// The audit every B2 report carries: zero means no request left this
// machine, a model host included.
const attempts = outboundAttempts();
console.log(
  `outbound: ${attempts.length} refused call(s) off this machine${attempts.length ? ` (${[...new Set(attempts.map((attempt) => attempt.host))].join(", ")})` : ""}`,
);
if (values["json-out"]) {
  await writeFile(
    values["json-out"],
    JSON.stringify(
      { verdicts, outbound: { refused: attempts.length, attempts } },
      null,
      2,
    ),
  );
  console.log(`Per-journey detail written to ${values["json-out"]}`);
}
process.exit(
  attempts.length || verdicts.some((verdict) => verdict.problems.length)
    ? 1
    : 0,
);
