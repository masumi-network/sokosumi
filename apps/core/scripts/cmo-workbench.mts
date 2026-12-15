import { type ChildProcess, execSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CMO_MONTH_CALENDAR_MODEL } from "@/services/cmo-month-calendar.service";
import { CMO_STORY_BANK_MODEL } from "@/services/cmo-story-bank.service";
import { CMO_POST_HUMANIZER_MODEL } from "@/services/soko-bot-runtime/cmo-post-humanizer";
import { WORKBENCH_PRESETS } from "./cmo-workbench/presets";
import {
  STEP_DEFINITIONS,
  type StepId,
  type WorkbenchRun,
  type WorkbenchRunConfig,
  type WorkbenchStreamEvent,
} from "./cmo-workbench/types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = resolve(__dirname, "..");
const RUNS_DIR = join(CORE_DIR, ".cmo-workbench-runs");
const UI_HTML_PATH = join(__dirname, "cmo-workbench", "ui.html");
const RUNNER_PATH = join(__dirname, "cmo-workbench", "runner.mts");
const EVENT_PREFIX = "__WB_EVENT__:";

mkdirSync(RUNS_DIR, { recursive: true });

const args = process.argv.slice(2);
const portArgIdx = args.indexOf("--port");
const PORT = Number(
  (portArgIdx >= 0 ? args[portArgIdx + 1] : undefined) ??
    process.env.CMO_WORKBENCH_PORT ??
    4310,
);
const NO_OPEN = args.includes("--no-open");

const AVAILABLE_MODELS = [
  "deepseek/deepseek-v4.1-flash",
  "openai/gpt-6-luna",
  "openai/gpt-6.2-sol",
  "openai/gpt-6.2-astra",
  "anthropic/claude-sonnet-4.5",
  "google/gemini-3-flash-preview",
];

function getGitInfo(): {
  gitBranch: string;
  gitCommit: string;
  dirtyFiles: string[];
} {
  try {
    const gitBranch = execSync("git branch --show-current", {
      cwd: CORE_DIR,
      encoding: "utf8",
    }).trim();
    const gitCommit = execSync("git rev-parse --short HEAD", {
      cwd: CORE_DIR,
      encoding: "utf8",
    }).trim();
    const statusRaw = execSync("git status --short", {
      cwd: CORE_DIR,
      encoding: "utf8",
    });
    const dirtyFiles = statusRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20);
    return { gitBranch, gitCommit, dirtyFiles };
  } catch {
    return { gitBranch: "unknown", gitCommit: "unknown", dirtyFiles: [] };
  }
}

function mapFileToStep(relPath: string): { index: number; id: StepId } {
  const lower = relPath.toLowerCase();
  if (lower.includes("cmo-site-pages") || lower.includes("cmo-site-index")) {
    return { index: 0, id: "step0" };
  }
  if (lower.includes("brand-brain")) {
    return { index: 1, id: "step1" };
  }
  if (lower.includes("cmo-industry") || lower.includes("cmo-daily-news")) {
    return { index: 2, id: "step2" };
  }
  if (lower.includes("cmo-strategy")) {
    return { index: 3, id: "step3" };
  }
  if (lower.includes("cmo-month-slots") || lower.includes("cmo-post-formats")) {
    return { index: 4, id: "step4" };
  }
  if (lower.includes("cmo-story-bank")) {
    return { index: 5, id: "step5" };
  }
  if (lower.includes("cmo-month-calendar")) {
    return { index: 6, id: "step6" };
  }
  if (lower.includes("cmo-product-context")) {
    return { index: 7, id: "step7" };
  }
  if (
    lower.includes("cmo-month-writer") ||
    lower.includes("cmo-month-points")
  ) {
    return { index: 8, id: "step8" };
  }
  if (
    lower.includes("cmo-post-humanizer") ||
    lower.includes("social-post-writing")
  ) {
    return { index: 9, id: "step9" };
  }
  if (lower.includes("cmo-picture") || lower.includes("cmo-media")) {
    return { index: 10, id: "step10" };
  }
  if (lower.includes("cmo-month-review")) {
    return { index: 11, id: "step11" };
  }
  return { index: 8, id: "step8" };
}

function saveRun(run: WorkbenchRun): void {
  const filePath = join(RUNS_DIR, `${run.id}.json`);
  writeFileSync(filePath, JSON.stringify(run, null, 2), "utf8");
}

function loadRun(id: string): WorkbenchRun | null {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "");
  const filePath = join(RUNS_DIR, `${safe}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as WorkbenchRun;
  } catch {
    return null;
  }
}

function listRunSummaries(): Array<{
  id: string;
  createdAt: string;
  status: string;
  gitBranch: string;
  gitCommit: string;
  presetId: string;
  businessName: string;
  sampleSize: number;
  startFromStep: number;
  writerModel: string;
  triggerReason?: string;
  scorecard: WorkbenchRun["scorecard"];
}> {
  if (!existsSync(RUNS_DIR)) return [];
  const files = readdirSync(RUNS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, 40);
  const out = [];
  for (const f of files) {
    try {
      const run = JSON.parse(
        readFileSync(join(RUNS_DIR, f), "utf8"),
      ) as WorkbenchRun;
      out.push({
        id: run.id,
        createdAt: run.createdAt,
        status: run.status,
        gitBranch: run.gitBranch,
        gitCommit: run.gitCommit,
        presetId: run.config.presetId,
        businessName: run.checkpoint?.businessName ?? run.config.presetId,
        sampleSize: run.config.sampleSize,
        startFromStep: run.config.startFromStep,
        writerModel: run.config.models.writer,
        triggerReason: run.config.triggerReason,
        scorecard: run.scorecard,
      });
    } catch {
      // ignore corrupted file
    }
  }
  return out;
}

const sseClients = new Set<ServerResponse>();

function broadcast(event: WorkbenchStreamEvent): void {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

let activeChild: ChildProcess | null = null;
let activeRun: WorkbenchRun | null = null;

function stopActiveRun(): boolean {
  if (!activeChild) return false;
  try {
    activeChild.kill("SIGTERM");
  } catch {
    // ignore
  }
  activeChild = null;
  if (activeRun && activeRun.status === "running") {
    activeRun.status = "stopped";
    activeRun.finishedAt = new Date().toISOString();
    saveRun(activeRun);
    broadcast({ type: "run-finished", run: activeRun });
  }
  return true;
}

function startRun(rawConfig: Partial<WorkbenchRunConfig>): WorkbenchRun {
  stopActiveRun();

  const git = getGitInfo();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const runId = `${timestamp}-${randomBytes(3).toString("hex")}`;

  const config: WorkbenchRunConfig = {
    presetId: rawConfig.presetId || WORKBENCH_PRESETS[0]!.id,
    customUrl: rawConfig.customUrl?.trim() || undefined,
    customBusinessName: rawConfig.customBusinessName?.trim() || undefined,
    sampleSize: Math.max(2, Math.min(50, Number(rawConfig.sampleSize) || 6)),
    startFromStep: Math.max(
      0,
      Math.min(11, Number(rawConfig.startFromStep ?? 4)),
    ),
    baseRunId: rawConfig.baseRunId || undefined,
    includeTriviaTraps: rawConfig.includeTriviaTraps !== false,
    runJevGuardrail: rawConfig.runJevGuardrail !== false,
    enableVisuals: rawConfig.enableVisuals === true,
    maxVisuals: Math.max(1, Math.min(6, Number(rawConfig.maxVisuals) || 2)),
    models: {
      storyBank: rawConfig.models?.storyBank || CMO_STORY_BANK_MODEL,
      calendar: rawConfig.models?.calendar || CMO_MONTH_CALENDAR_MODEL,
      writer: rawConfig.models?.writer || CMO_POST_HUMANIZER_MODEL,
      editorialGate:
        rawConfig.models?.editorialGate || CMO_POST_HUMANIZER_MODEL,
    },
    promptOverrides: rawConfig.promptOverrides,
    triggerReason: rawConfig.triggerReason,
  };

  const previousRun = config.baseRunId ? loadRun(config.baseRunId) : null;

  const initialRun: WorkbenchRun = {
    id: runId,
    createdAt: new Date().toISOString(),
    status: "running",
    gitBranch: git.gitBranch,
    gitCommit: git.gitCommit,
    dirtyFiles: git.dirtyFiles,
    config,
    steps: [],
    posts: [],
    scorecard: null,
    checkpoint: previousRun?.checkpoint ?? ({} as WorkbenchRun["checkpoint"]),
  };

  activeRun = initialRun;

  const inputFile = join(tmpdir(), `cmo-workbench-input-${runId}.json`);
  writeFileSync(
    inputFile,
    JSON.stringify({ run: initialRun, previousRun }),
    "utf8",
  );

  // Spawn a FRESH tsx child process so every run executes the exact latest source code on disk!
  const tsxBin = join(CORE_DIR, "node_modules", ".bin", "tsx");
  const cmd = existsSync(tsxBin) ? tsxBin : "tsx";
  const child = spawn(cmd, ["--env-file=.env", RUNNER_PATH, inputFile], {
    cwd: CORE_DIR,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChild = child;

  let stdoutBuffer = "";
  let stderrText = "";

  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split("\n");
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith(EVENT_PREFIX)) continue;
      try {
        const event = JSON.parse(
          line.slice(EVENT_PREFIX.length),
        ) as WorkbenchStreamEvent;
        if (event.type === "run-started") {
          activeRun = event.run;
        } else if (event.type === "step-update" && activeRun) {
          const idx = activeRun.steps.findIndex((s) => s.id === event.step.id);
          if (idx >= 0) activeRun.steps[idx] = event.step;
        } else if (event.type === "posts-update" && activeRun) {
          activeRun.posts = event.posts;
        } else if (event.type === "run-finished") {
          activeRun = event.run;
          saveRun(event.run);
        }
        broadcast(event);
      } catch {
        // ignore non-event lines
      }
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stderrText += text;
    process.stderr.write(`[workbench-runner] ${text}`);
  });

  child.on("close", (code) => {
    try {
      unlinkSync(inputFile);
    } catch {
      // ignore
    }
    if (activeChild === child) {
      activeChild = null;
    }
    if (activeRun && activeRun.id === runId && activeRun.status === "running") {
      activeRun.status = code === 0 ? "done" : "error";
      activeRun.finishedAt = new Date().toISOString();
      if (code !== 0) {
        activeRun.error =
          stderrText.trim().slice(-2000) || `Runner exited with code ${code}`;
      }
      saveRun(activeRun);
      broadcast({ type: "run-finished", run: activeRun });
    }
  });

  return initialRun;
}

// Poll mtimes on CMO pipeline source files (0 open FDs, immune to macOS EMFILE)
const WATCHED_FILES = [
  "src/services/cmo-site-pages.service.ts",
  "src/services/cmo-site-index.ts",
  "src/services/brand-brain.service.ts",
  "src/services/evals/cmo-brand-checks.ts",
  "src/services/cmo-industry.service.ts",
  "src/services/cmo-daily-news.service.ts",
  "src/services/cmo-strategy.service.ts",
  "src/services/cmo-month-slots.ts",
  "src/services/cmo-post-formats.ts",
  "src/services/cmo-story-bank.service.ts",
  "src/services/cmo-story-bank-schema.ts",
  "src/services/cmo-month-calendar.service.ts",
  "src/services/cmo-product-context.service.ts",
  "src/services/soko-bot-runtime/cmo-month-writer.ts",
  "src/services/soko-bot-runtime/cmo-month-points.ts",
  "src/services/soko-bot-runtime/cmo-post-humanizer.ts",
  "src/lib/social-post-writing.ts",
  "src/services/cmo-pictures.service.ts",
  "src/services/cmo-picture-style.service.ts",
  "src/services/cmo-month-review.service.ts",
];

const lastMtimeByFile = new Map<string, number>();
for (const rel of WATCHED_FILES) {
  const full = join(CORE_DIR, rel);
  try {
    lastMtimeByFile.set(rel, statSync(full).mtimeMs);
  } catch {
    // ignore missing file
  }
}

setInterval(() => {
  for (const rel of WATCHED_FILES) {
    const full = join(CORE_DIR, rel);
    let mtimeMs: number;
    try {
      mtimeMs = statSync(full).mtimeMs;
    } catch {
      continue;
    }
    const prev = lastMtimeByFile.get(rel);
    if (prev !== undefined && mtimeMs !== prev) {
      lastMtimeByFile.set(rel, mtimeMs);
      const mapped = mapFileToStep(rel);
      console.log(
        `[cmo:workbench] File changed: ${rel} -> maps to Step ${mapped.index} (${mapped.id})`,
      );
      broadcast({
        type: "file-changed",
        file: rel,
        mappedStep: mapped.index,
        mappedStepId: mapped.id,
        timestamp: new Date().toISOString(),
      });
    } else if (prev === undefined) {
      lastMtimeByFile.set(rel, mtimeMs);
    }
  }
}, 1_000);

async function readBody(req: IncomingMessage): Promise<string> {
  return await new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(readFileSync(UI_HTML_PATH, "utf8"));
    return;
  }

  if (req.method === "GET" && pathname === "/api/bootstrap") {
    const git = getGitInfo();
    const runs = listRunSummaries();
    const latestRun =
      activeRun ?? (runs.length > 0 ? loadRun(runs[0]!.id) : null);
    sendJson(res, 200, {
      git,
      stepDefinitions: STEP_DEFINITIONS,
      presets: WORKBENCH_PRESETS.map((p) => ({
        id: p.id,
        label: p.label,
        businessName: p.businessName,
        websiteUrl: p.websiteUrl,
        description: p.description,
      })),
      availableModels: AVAILABLE_MODELS,
      defaultModels: {
        storyBank: CMO_STORY_BANK_MODEL,
        calendar: CMO_MONTH_CALENDAR_MODEL,
        writer: CMO_POST_HUMANIZER_MODEL,
        editorialGate: CMO_POST_HUMANIZER_MODEL,
      },
      runs,
      latestRun,
      isRunning: Boolean(activeChild),
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/runs") {
    sendJson(res, 200, { runs: listRunSummaries() });
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/runs/")) {
    const id = pathname.slice("/api/runs/".length);
    if (activeRun && activeRun.id === id) {
      sendJson(res, 200, { run: activeRun });
      return;
    }
    const found = loadRun(id);
    if (!found) {
      sendJson(res, 404, { error: "Run not found" });
      return;
    }
    sendJson(res, 200, { run: found });
    return;
  }

  if (req.method === "POST" && pathname === "/api/run") {
    try {
      const raw = await readBody(req);
      const parsed = raw
        ? (JSON.parse(raw) as Partial<WorkbenchRunConfig>)
        : {};
      const run = startRun(parsed);
      sendJson(res, 200, { run });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/stop") {
    const stopped = stopActiveRun();
    sendJson(res, 200, { stopped });
    return;
  }

  if (req.method === "GET" && pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

// Periodic SSE heartbeat
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      sseClients.delete(res);
    }
  }
}, 20_000);

server.listen(PORT, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`\n  CMO Pipeline Interactive Eval Workbench`);
  console.log(`  URL:      ${url}`);
  console.log(
    `  Watching: apps/core/src/services/*cmo*.ts + social-post-writing.ts`,
  );
  console.log(`  Runs dir: ${RUNS_DIR}\n`);
  if (!NO_OPEN) {
    const opener =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "start"
          : "xdg-open";
    spawn(opener, [url], { stdio: "ignore", detached: true }).unref();
  }
});
