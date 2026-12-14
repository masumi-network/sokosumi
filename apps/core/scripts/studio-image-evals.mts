import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  casesFile,
  type Evidence,
  entryPoints,
  fixtures,
  gatewayAuthMode,
  hash,
  repo,
  selectCases,
} from "./studio-image-evals-data.mjs";
import { useLocalEvalEnvironment } from "./studio-image-evals-env.mjs";
import { renderRun } from "./studio-image-evals-report.mjs";

const { values: v } = parseArgs({
  options: {
    plan: { type: "boolean" },
    "dry-run": { type: "boolean" },
    suite: { type: "string", default: "baseline" },
    case: { type: "string" },
    surface: { type: "string", default: "all" },
    label: { type: "string", default: "baseline" },
    out: { type: "string" },
    "budget-usd": { type: "string", default: "5" },
    judge: { type: "boolean" },
    "no-judge": { type: "boolean" },
  },
});
const cap = Number(v["budget-usd"]);
if (
  !Number.isFinite(cap) ||
  cap < 0 ||
  !v.label ||
  !/^[a-zA-Z0-9._-]+$/.test(v.label) ||
  (v.judge && v["no-judge"])
)
  throw Error("Invalid label, budget or judge options");
const plan = Boolean(v.plan || v["dry-run"]);
const data = await casesFile();
const cases = selectCases(data.cases, v.suite!, v.surface!, v.case);
const sha = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: repo,
  encoding: "utf8",
}).trim();
const out = resolve(
  v.out ??
    join(
      tmpdir(),
      "sokosumi-studio-evals",
      new Date().toISOString().replaceAll(":", "-") + "-" + v.label,
    ),
);
await mkdir(dirname(out), { recursive: true });
await mkdir(out, { mode: 0o700 });
const judge = Boolean(v.judge);
const estimatedUsd = cases.reduce(
  (sum, c) => sum + c.estimatedUsd + (judge ? 0.03 : 0),
  0,
);
const authMode = gatewayAuthMode(
  process.env.AI_GATEWAY_API_KEY,
  process.env.VERCEL_OIDC_TOKEN,
);
const missing = ["FAL_KEY", "DATABASE_URL"].filter(
  (k) => !process.env[k]?.trim(),
);
if (!authMode) missing.push("a usable AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN");
const dbURL = URL.parse(process.env.DATABASE_URL ?? "");
let blocker = missing.length ? "Missing " + missing.join(", ") : undefined;
if (
  !blocker &&
  (!dbURL ||
    !["localhost", "127.0.0.1", "[::1]"].includes(dbURL.hostname) ||
    !["postgres:", "postgresql:"].includes(dbURL.protocol))
)
  blocker = "DATABASE_URL must name a local PostgreSQL database";
if (process.env.VERCEL || process.env.NODE_ENV === "production")
  blocker = "Run in a local development process";
if (estimatedUsd > cap) blocker = "Planned estimate exceeds budget";
const records: Evidence[] = [];
for (const c of cases) {
  const dir = join(out, c.id);
  await mkdir(dir);
  const r: Evidence = {
    case: c,
    sha,
    mode: plan ? "plan" : "live",
    entryPoint: entryPoints[c.surface],
    status: plan ? "planned" : "blocked",
    references: [],
    artifacts: [],
    jobs: [],
    tools: [],
    events: [],
    provider: [],
  };
  for (const ref of c.references)
    if ("file" in ref) {
      const bytes = await readFile(join(fixtures, ref.file));
      await writeFile(join(dir, ref.file), bytes);
      r.references.push({ role: ref.role, file: ref.file, hash: hash(bytes) });
    }
  records.push(r);
  console.log(
    c.id +
      " | " +
      r.entryPoint +
      " | " +
      (c.expected.tools.join(", ") || "advance, style check, pick, attach") +
      " | " +
      c.expected.jobs.join("–") +
      " image jobs | estimated $" +
      (c.estimatedUsd + (judge ? 0.03 : 0)).toFixed(2),
  );
}
const instructions = await readFile(
  join(repo, "apps/web/agents/image-studio/agent/instructions.md"),
);
await writeFile(join(out, "studio-instructions.md"), instructions);
const manifest = {
  version: 1,
  studioInstructionHash: hash(instructions),
  sha,
  label: v.label,
  mode: plan ? "plan" : "live",
  brand: data.brand,
  cases: cases.map((c) => c.id),
  budgetUsd: cap,
  estimatedUsd,
  judge,
  preflight: blocker ?? "ready",
  fixtureHashes: Object.fromEntries(
    await Promise.all(
      [
        ...new Set(
          cases.flatMap((c) =>
            c.references.flatMap((ref) => ("file" in ref ? [ref.file] : [])),
          ),
        ),
        "cases.json",
        "sku-fern.png",
        "sku-ember.png",
        "cuso-wave.png",
        "layout.png",
        "logo.png",
      ].map(async (f) => [f, hash(await readFile(join(fixtures, f)))]),
    ),
  ),
};
await writeFile(join(out, "run.json"), JSON.stringify(manifest, null, 2));
const save = async (r: Evidence) =>
  writeFile(join(out, r.case.id, "result.json"), JSON.stringify(r, null, 2));
for (const r of records) {
  if (!plan && blocker) r.error = blocker;
  await save(r);
}
if (!plan && !blocker) {
  if (authMode === "oidc") delete process.env.AI_GATEWAY_API_KEY;
  await useLocalEvalEnvironment(out);
  let world:
    | Awaited<
        ReturnType<typeof import("./studio-image-evals-live.mjs").liveWorld>
      >
    | undefined;
  const loadLive = () => import("./studio-image-evals-live.mjs");
  try {
    const { liveWorld } = await loadLive();
    world = await liveWorld(
      out,
      cap,
      data.brand,
      cases.some((c) => c.surface === "studio-chat"),
    );
    for (const r of records) {
      const start = Date.now();
      r.status = "running";
      await save(r);
      try {
        await world.run(r, join(out, r.case.id), judge);
        r.status = "completed";
      } catch (error) {
        r.status = "failed";
        r.error = safeError(error);
        process.exitCode = 1;
      } finally {
        r.elapsedMs = Date.now() - start;
        await save(r);
      }
      if (
        r.status === "failed" &&
        /budget exhausted|unpriced|no price|unauthenticated/i.test(
          r.error ?? "",
        )
      ) {
        for (const pending of records.filter((x) => x.status === "blocked")) {
          pending.error = "Stopped at the provider or budget preflight";
          await save(pending);
        }
        break;
      }
    }
  } catch (error) {
    blocker = safeError(error);
    for (const r of records.filter((x) => x.status === "blocked")) {
      r.error = blocker;
      await save(r);
    }
    process.exitCode = 1;
  } finally {
    world?.close();
  }
}
if (!plan && blocker) {
  console.error(blocker);
  process.exitCode = 1;
}
const passed = await renderRun(out);
if (!plan && !passed) process.exitCode = 1;
console.log("Report " + join(out, "report.html"));
function safeError(e: unknown) {
  let s = e instanceof Error ? e.message : "Run failed";
  for (const [key, value] of Object.entries(process.env))
    if (value && /(?:KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL)/.test(key))
      s = s.replaceAll(value, "[redacted]");
  return s.replace(/https?:\/\/[^\s]+/g, "[resource]").slice(0, 600);
}
